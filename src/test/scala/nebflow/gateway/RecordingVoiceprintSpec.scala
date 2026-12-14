package nebflow.gateway

import cats.effect.unsafe.implicits.global
import io.circe.Json
import munit.FunSuite

/**
 * 本机声纹库（recording-panel 批 1）：CRUD 原子写、通用余弦、0.6 阈值边界、
 * 跨 embedding_model 不误匹配、同文稿冲突（两个标签命中同一条声纹 ⇒ 高者胜）、
 * 自动认人降级（无名单 ⇒ 空映射）。
 */
class RecordingVoiceprintSpec extends FunSuite:

  private val Model = "campplus-54158b13"

  private def entry(
    name: String,
    vec: Vector[Double],
    model: String = Model,
    id: String = ""
  ): VoiceprintEntry =
    VoiceprintEntry(
      id = id,
      name = name,
      embedding = vec,
      embeddingModel = model,
      speechS = Some(744.0),
      sourceRecordingId = Some("rec-x"),
      sourceRecordingTitle = Some("组会"),
      registeredAtMs = 0L
    )

  private def withDataRoot[A](f: => A): A =
    val tmp = os.temp.dir(prefix = "vp-store-")
    val original = nebflow.shared.PathUtil.dataRoot
    nebflow.shared.PathUtil.setDataRoot(tmp)
    try f
    finally
      nebflow.shared.PathUtil.setDataRoot(original)
      os.remove.all(tmp)

  // ── 余弦 ──────────────────────────────────────────────────────────────────

  test("cosine：同向=1、正交=0、反向=-1、零向量=0、单位向量点积即余弦") {
    assertEquals(VoiceprintStore.cosineSimilarity(Vector(1.0, 0.0), Vector(1.0, 0.0)), 1.0)
    assertEquals(VoiceprintStore.cosineSimilarity(Vector(1.0, 0.0), Vector(0.0, 1.0)), 0.0)
    assert(
      math.abs(VoiceprintStore.cosineSimilarity(Vector(1.0, 0.0), Vector(-1.0, 0.0)) + 1.0) < 1e-12
    )
    assertEquals(VoiceprintStore.cosineSimilarity(Vector(0.0, 0.0), Vector(1.0, 0.0)), 0.0)
    // 非单位向量：比值语义不变。
    val a = Vector(3.0, 4.0)
    val b = Vector(6.0, 8.0)
    assert(math.abs(VoiceprintStore.cosineSimilarity(a, b) - 1.0) < 1e-12)
    assert(VoiceprintStore.cosineSimilarity(Vector.empty, Vector(1.0)) == 0.0)
  }

  // ── 阈值边界（0.6，可调）──────────────────────────────────────────────────

  test("bestMatch：相似度跨 0.6 线（过线取人 / 不过线不认）") {
    // 与 (1,0) 的余弦=首分量：0.61 过线、0.59 不过线（起步阈值 0.6，可调；
    // 实测认对中位 0.87、第二候选最高 0.57）。
    val lib = List(entry("张老师", Vector(1.0, 0.0)))
    val hit = VoiceprintStore.bestMatch(Vector(0.61, math.sqrt(1 - 0.61 * 0.61)), Model, lib, threshold = 0.6)
    assertEquals(hit.map(_._1.name), Some("张老师"))
    val miss = VoiceprintStore.bestMatch(Vector(0.59, math.sqrt(1 - 0.59 * 0.59)), Model, lib, threshold = 0.6)
    assertEquals(miss, None)
    // 阈值可调：0.5 时 0.59 也认。
    val loosened = VoiceprintStore.bestMatch(Vector(0.59, math.sqrt(1 - 0.59 * 0.59)), Model, lib, threshold = 0.5)
    assertEquals(loosened.map(_._1.name), Some("张老师"))
  }

  test("bestMatch：跨 embedding_model 不参与比对（即使相似度 1.0 也不命中）") {
    val lib = List(entry("张老师", Vector(1.0, 0.0), model = "campplus-54158b13"))
    val sameVecDiffModel = VoiceprintStore.bestMatch(Vector(1.0, 0.0), "campplus-old", lib, 0.6)
    assertEquals(sameVecDiffModel, None)
    val sameModel = VoiceprintStore.bestMatch(Vector(1.0, 0.0), "campplus-54158b13", lib, 0.6)
    assertEquals(sameVecDiffModel.isEmpty, true)
    assert(sameModel.isDefined)
  }

  test("bestMatch：取最高相似度者") {
    val lib = List(
      entry("甲", Vector(1.0, 0.0)),
      entry("乙", Vector(0.7, math.sqrt(1 - 0.7 * 0.7)))
    )
    val hit = VoiceprintStore.bestMatch(Vector(0.72, math.sqrt(1 - 0.72 * 0.72)), Model, lib, 0.6)
    assertEquals(hit.map(_._1.name), Some("乙"))
  }

  // ── 自动认人与冲突 ────────────────────────────────────────────────────────

  test("autoAssign：两个标签命中同一条声纹 ⇒ 相似度高者得名字，低者保留标签") {
    val lib = List(entry("张老师", Vector(1.0, 0.0)))
    val profiles = List(
      SpeakerProfileData("S01", Some(744.0), Vector(0.95, math.sqrt(1 - 0.95 * 0.95)), Model),
      SpeakerProfileData("S02", Some(31.0), Vector(0.61, math.sqrt(1 - 0.61 * 0.61)), Model)
    )
    val assigned = VoiceprintStore.autoAssign(profiles, lib, 0.6)
    assertEquals(assigned.get("S01"), Some(lib.head.id))
    assertEquals(assigned.contains("S02"), false) // 0.61 也过线，但声纹已被高者认领 ⇒ 不认领
  }

  test("autoAssign：不同声纹各自命中；全不过线 ⇒ 空映射；名单空 ⇒ 降级空映射") {
    val lib = List(
      entry("张老师", Vector(1.0, 0.0), id = "vp-a"),
      entry("师弟", Vector(0.0, 1.0), id = "vp-b")
    )
    val profiles = List(
      SpeakerProfileData("S01", None, Vector(0.98, 0.2), Model),
      SpeakerProfileData("S02", None, Vector(0.2, 0.98), Model)
    )
    val assigned = VoiceprintStore.autoAssign(profiles, lib, 0.6)
    assertEquals(assigned.get("S01"), Some("vp-a"))
    assertEquals(assigned.get("S02"), Some("vp-b"))
    // 都不过线：2D 正象限同时避开两轴做不到（(0.5,0.5) 对两轴余弦 0.707≥0.6），
    // 用 3D 单位向量——每轴分量 0.55 < 0.6 ⇒ 对任一基向量都不过线。
    val low = VoiceprintStore.autoAssign(
      List(
        SpeakerProfileData("S01", None, Vector(0.55, 0.55, math.sqrt(1 - 2 * 0.55 * 0.55)), Model)
      ),
      lib,
      0.6
    )
    assertEquals(low, Map.empty)
    // 名单空：有 profiles 也降级。
    assertEquals(VoiceprintStore.autoAssign(profiles, Nil, 0.6), Map.empty)
  }

  // ── CRUD（盘上原子写）─────────────────────────────────────────────────────

  test("voiceprint 库：add/rename/remove/list 走 <dataRoot>/voiceprints.json（响应体不带向量）") {
    withDataRoot {
      val saved = VoiceprintStore.add(entry("张老师", Vector(0.1, 0.2))).unsafeRunSync()
      assert(saved.id.nonEmpty)
      val listed1 = VoiceprintStore.list().unsafeRunSync()
      assertEquals(listed1.map(_.name), List("张老师"))
      assertEquals(listed1.head.embedding, Vector(0.1, 0.2))

      val renamed = VoiceprintStore.rename(saved.id, "老张").unsafeRunSync()
      assertEquals(renamed.map(_.name), Some("老张"))
      assertEquals(VoiceprintStore.list().unsafeRunSync().map(_.name), List("老张"))

      // 响应形状：asJson 只带 dims，不带 embedding 向量。
      val j = renamed.get.asJson
      assertEquals(j.hcursor.downField("embedding").as[Json].isRight, false)
      assertEquals(j.hcursor.downField("dims").as[Int], Right(2))

      val removed = VoiceprintStore.remove(saved.id).unsafeRunSync()
      assertEquals(removed, true)
      assertEquals(VoiceprintStore.list().unsafeRunSync(), Nil)
      assertEquals(VoiceprintStore.remove("no-such").unsafeRunSync(), false)
    }
  }

  test("改名顺手登记的 speech_s 下限读数来自配置（默认 30，路由层负责提示）") {
    // 契约面：RecordingEngineConfig 默认值钉形（Kai 补充事实第 6 条）。
    assertEquals(RecordingEngineConfig.DefaultVoiceprintThreshold, 0.6)
    assertEquals(RecordingEngineConfig.DefaultVoiceprintMinSpeechS, 30)
  }
end RecordingVoiceprintSpec
