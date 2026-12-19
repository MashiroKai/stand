package nebflow.gateway

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.{FileChangesOffload, SessionStore}
import nebflow.shared.{JsonArrayStream, UiMessage}

/**
 * Ledger #5496 evidence runner (test scope, invoked through `sbt Test/runMain`).
 *
 * Operates ONLY on a copied `.ui.json` placed under the worktree evidence tmp dir:
 *  1. streams the pristine legacy copy to record size / heavy-fileChanges count and
 *     extracts a page containing a delegate receipt (raw rows → WS outbound bytes);
 *  2. runs the real startup shrink migration on the copy;
 *  3. re-reads the same page through SessionStore + WS compaction and compares the
 *     outbound JSON byte-for-byte;
 *  4. fetches the sampled receipt through `SessionRoutes.queryFileChanges` and
 *     compares the full diff payload with the inline legacy payload.
 */
object UiFileOffloadEvidenceMain:

  private def sha256(s: String): String =
    val d =
      java.security.MessageDigest.getInstance("SHA-256").digest(s.getBytes(java.nio.charset.StandardCharsets.UTF_8))
    val sb = new StringBuilder(64)
    d.foreach(b => sb.append(f"${b & 0xff}%02x"))
    sb.result()

  def main(args: Array[String]): Unit =
    val opts = args.grouped(2).collect { case Array(k, v) if k.startsWith("--") => k.stripPrefix("--") -> v }.toMap
    val sessionsDir = os.Path(opts("sessions-dir"))
    val sid = opts("sid")
    val outPath = os.Path(opts("out"))
    val ui = sessionsDir / s"$sid.ui.json"
    val initialSize = os.size(ui)
    val initialMtime = os.mtime(ui)
    val initialHash = sha256(os.read(ui))

    // ── 1. Pristine raw scan (legacy inline form) ─────────────────────────────
    var total = 0
    var heavyIndices = scala.collection.mutable.ArrayBuffer.empty[Int]
    var sampleTs: Option[Long] = None
    var sampleNode: Option[String] = None
    var sampleGen: Option[Long] = None
    var sampleIdx = -1
    val okScan = JsonArrayStream.foreach(ui) { j =>
      val idx = total
      total += 1
      if j.hcursor.get[String]("type").toOption.contains("user") then
        j.hcursor.downField("fileChanges").focus.foreach { fc =>
          if FileChangesOffload.hasHeavyFileChanges(fc) then
            heavyIndices += idx
            if sampleIdx < 0 then
              sampleIdx = idx
              sampleTs = j.hcursor.get[Long]("timestamp").toOption
              sampleNode = fc.hcursor.get[String]("nodeId").toOption
              sampleGen = fc.hcursor.get[Long]("generatedAt").toOption
        }
    }
    assert(okScan, "pristine copy must be a valid JSON array")
    assert(sampleIdx >= 0, "copy must contain at least one heavy fileChanges row")
    val pageSize = 20
    val windowStart = math.max(0, sampleIdx - 5)
    val windowEnd = math.min(total, windowStart + pageSize)
    val windowLimit = windowEnd - windowStart

    var i2 = 0
    val pageRows = scala.collection.mutable.ListBuffer.empty[UiMessage]
    var sampleUser: Option[UiMessage.User] = None
    val okPage = JsonArrayStream.foreach(ui) { j =>
      val idx = i2
      i2 += 1
      if idx == sampleIdx then sampleUser = j.as[UiMessage].toOption.collect { case u: UiMessage.User => u }
      if idx >= windowStart && idx < windowEnd then j.as[UiMessage].toOption.foreach(pageRows += _)
    }
    assert(okPage && pageRows.size == windowLimit, s"page extract failed: ${pageRows.size}/$windowLimit")
    val beforePageOut = WsSessionChatHandlers.compactHistoryMessagesForWs(pageRows.toList, windowStart)._1
    val beforePageBytes = beforePageOut.map(_.noSpaces)
    val beforePageSha = sha256(beforePageBytes.mkString("\n"))
    val fullPayload = sampleUser.flatMap(_.fileChanges).getOrElse(Json.Null)
    val fullPayloadStr = fullPayload.noSpaces
    val fullPayloadSha = sha256(fullPayloadStr)
    val fullFileJson = fullPayload.hcursor.downField("files").downArray.focus
    val mainUntouchedAfterScan =
      sha256(os.read(ui)) == initialHash && os.size(ui) == initialSize && os.mtime(ui) == initialMtime
    assert(mainUntouchedAfterScan, "pristine scan must not mutate the copied main file")

    // ── 2. Real startup shrink migration on the copy ──────────────────────────
    val store = SessionStore(sessionsDir, sessionsDir / os.up / "tasks")
    store.shrinkOversizedUiFilesForTest.unsafeRunSync()
    val afterSize = os.size(ui)
    val sidecarDir = FileChangesOffload.sidecarDir(sessionsDir, sid)
    val sidecarFiles =
      if os.exists(sidecarDir) then os.list(sidecarDir).filter(_.last.endsWith(".json")).toList else Nil
    val sidecarBytes = sidecarFiles.foldLeft(0L)((acc, p) => acc + os.size(p))
    val rawAfter = os.read(ui)
    val heavyRemaining = rawAfter.contains("\"diffText\":")
    assert(!heavyRemaining, "migration must remove inline heavy diff fields")
    assert(afterSize <= 20L * 1024L * 1024L, s"migrated main too large: $afterSize")

    // ── 3. Same page through SessionStore + WS compaction after migration ─────
    val store2 = SessionStore(sessionsDir, sessionsDir / os.up / "tasks2")
    val (pageAfter, totalAfter, offsetAfter, _) =
      store2.getHistoryPage(sid, windowLimit, Some(windowEnd)).unsafeRunSync()
    assert(totalAfter == total, s"row count changed: $totalAfter != $total")
    assert(offsetAfter == windowStart, s"page offset changed: $offsetAfter != $windowStart")
    val afterPageOut = WsSessionChatHandlers.compactHistoryMessagesForWs(pageAfter, offsetAfter)._1
    val afterPageBytes = afterPageOut.map(_.noSpaces)
    val afterPageSha = sha256(afterPageBytes.mkString("\n"))
    val pageIdentical = afterPageBytes == beforePageBytes

    // ── 4. On-demand endpoint after migration vs legacy inline payload ───────
    val nodeArg = sampleNode
    val genArg = sampleGen
    val tsArg = sampleTs
    val onDemand = SessionRoutes
      .queryFileChanges(store2, sid, None, nodeArg, genArg, tsArg)
      .unsafeRunSync()
    val onDemandPath = fullPayload.hcursor
      .downField("files")
      .downArray
      .get[String]("path")
      .toOption
    val onDemandFile = onDemandPath match
      case Some(path) =>
        SessionRoutes.queryFileChanges(store2, sid, Some(path), nodeArg, genArg, tsArg).unsafeRunSync()
      case None => Left(Json.obj("noPath" -> true.asJson))
    val onDemandPayload = onDemand.toOption.flatMap(_.hcursor.downField("fileChanges").focus)
    val onDemandSha = sha256(onDemandPayload.map(_.noSpaces).getOrElse(""))
    val onDemandIdentical = onDemandPayload.map(_.noSpaces) == Some(fullPayloadStr)
    val onDemandFileIdentical = onDemandPath.exists { _ =>
      onDemandFile.toOption.flatMap(_.hcursor.downField("file").focus).map(_.noSpaces) ==
        fullFileJson.map(_.noSpaces)
    }

    val summary = Json.obj(
      "sessionId" -> sid.asJson,
      "initialSizeBytes" -> initialSize.asJson,
      "initialSizeMB" -> f"${initialSize / 1024.0 / 1024.0}%.2f".asJson,
      "afterSizeBytes" -> afterSize.asJson,
      "afterSizeMB" -> f"${afterSize / 1024.0 / 1024.0}%.2f".asJson,
      "totalRows" -> total.asJson,
      "heavyFileChangesRows" -> heavyIndices.size.asJson,
      "sampleReceiptIndex" -> sampleIdx.asJson,
      "sampleReceiptTimestamp" -> sampleTs.asJson,
      "sampleNodeId" -> sampleNode.asJson,
      "sidecarFiles" -> sidecarFiles.size.asJson,
      "sidecarBytes" -> sidecarBytes.asJson,
      "sidecarMB" -> f"${sidecarBytes / 1024.0 / 1024.0}%.2f".asJson,
      "page" -> Json.obj(
        "offset" -> windowStart.asJson,
        "limit" -> windowLimit.asJson,
        "beforeSha256" -> beforePageSha.asJson,
        "afterSha256" -> afterPageSha.asJson,
        "byteIdentical" -> pageIdentical.asJson
      ),
      "onDemand" -> Json.obj(
        "fullBeforeSha256" -> fullPayloadSha.asJson,
        "fullAfterSha256" -> onDemandSha.asJson,
        "fullIdentical" -> onDemandIdentical.asJson,
        "perPathIdentical" -> onDemandFileIdentical.asJson
      )
    )
    os.makeDir.all(outPath / os.up)
    os.write.over(outPath, summary.spaces2)
    println(summary.spaces2)
    assert(pageIdentical, "historyPage outbound bytes diverged after migration")
    assert(onDemandIdentical, "on-demand full payload diverged after migration")
    assert(onDemandFileIdentical, "on-demand per-path payload diverged after migration")

  end main

end UiFileOffloadEvidenceMain
