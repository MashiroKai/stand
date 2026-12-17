// recordingMossPrompt.js — 本地 MOSS 部署提示词（可复制文本；中英双语）。
//
// 用途：设置页「录音转写引擎」编辑面的「复制本地 MOSS 部署提示词」按钮把本模块
// 返回的文本写进剪贴板，用户粘贴给本地 AI 或照着实操：在本机部署一个 OpenAI 兼容
// 的 MOSS 服务 → 让 Stand 的录音转写引擎连上它 → 验证连通与转写。
//
// 契约单源（提示词里的字段 / 路径 / 状态码必须与这些实现一致；改后端时同步改这里）：
//   · 转写请求与 multipart 字段：OpenAiRecordingTranscriber.buildParts / transcribe
//   · verbose_json 返回体解析：OpenAiRecordingTranscriber.parseVerboseJson
//   · 健康检查落点与字段：OpenAiRecordingTranscriber.healthUrlsOf / parseHealth
//   · 音频格式白名单与转码：AudioTranscode.PassthroughExts / TranscodeExts
//   · 引擎校验与默认时长上限：RecordingEngineStore.validateEngine /
//     RecordingTasks.durationPrecheck
//   · 引擎编辑面字段：recordingEngineSettings.js editorHtml
//
// 提示词刻意写实：Stand 不支持自动安装 MOSS，也没有免登录的自动注册引擎接口 ——
// 「接入 Stand」一步必须由用户在界面手动填写，不能写成能自动完成。

const ZH_PROMPT = `请在本机部署一个供 Stand 录音转写使用的本地 MOSS 服务，按下面的接口契约实现并完成自检。Stand 当前通过「OpenAI 兼容」协议接入本地 MOSS；Stand 不会自动安装或启动 MOSS，也没有自动注册引擎的接口。

一、服务接口契约（与 Stand 现有实现一致，请勿改字段名）
1. 转写接口：POST http://127.0.0.1:8000/v1/audio/transcriptions
   - 端口 8000 只是示例地址；Stand 接受任意以 http:// 或 https:// 开头的完整接口地址，换端口或主机时在 Stand 里同步改「接口地址」即可。
   - 请求：multipart/form-data，字段如下：
     · file：音频文件。Stand 直通 wav / flac / ogg / mp3；m4a / aac / webm 会先由 Stand 所在机器的 ffmpeg 转成 16kHz 单声道 WAV 再上传。
     · response_format：Stand 固定发送 "verbose_json"。
     · model：仅当 Stand 引擎配置里填了「模型名」时才发送；本地示例可填 MOSS-Transcribe-Diarize。
     · hotwords：术语表，逗号分隔，可能不发送（Stand 最多截取 500 条）。
     · language：Stand 当前不发送，可忽略。
   - 鉴权：仅当 Stand 引擎配置了 API Key 时才带 Authorization: Bearer <key>；本地自用可以不校验。
2. 返回体：HTTP 200，application/json，verbose_json 形状：
   {"text":"全文","duration":12.3,"segments":[{"start":0.0,"end":3.2,"speaker":"S01","text":"……"}],"speaker_profiles":[{"speaker":"S01","speech_s":3.2,"embedding":[0.1,0.2],"embedding_model":"声纹模型标识"}],"truncated":false}
   - 多人录音 / 分说话人：每个 segment 必须带非空的 speaker（如 S01、S02），Stand 据此判定「分说话人」并按说话人分段显示。
   - 时间戳：segment 带数字 start / end（单位秒）。
   - 声纹（可选）：只有返回非空 speaker_profiles 才启用声纹登记与认人；没有声纹模型时返回空数组 []。每个 profile 需要 speaker、embedding（非空数字数组）、embedding_model（非空字符串），speech_s 可选。
   - 如果只返回纯文本或缺少 segments / speaker：Stand 不报错，但按「未知说话人、无时间戳」降级处理。
   - truncated 为 true 时 Stand 按失败处理；音频超过时长上限请返回 HTTP 413；鉴权失败返回 401 或 403；其它非 200 会显示为 HTTP 错误。
3. 健康检查：GET http://127.0.0.1:8000/health
   - Stand 依次尝试：先把接口地址去掉末尾的 /audio/transcriptions（或 /transcriptions）得到基址，再请求 <基址>/health（例如 http://127.0.0.1:8000/v1/health），拿不到读数再请求站点根 <scheme://host:port>/health（例如 http://127.0.0.1:8000/health）。
   - 返回 JSON：{"status":"ok","voiceprint_model":"声纹模型标识或 null","max_duration_s":14400}
   - status 为 "ok" 视为健康；voiceprint_model 为非空字符串即判定支持声纹（null 或缺失表示不支持）；max_duration_s 是单文件时长上限（秒）。Stand 转写任务的时长预检在引擎未另配上限时默认按 14400 秒（4 小时）处理。

二、部署后自检（请逐条执行并贴出结果）
1. 启动服务，确认本机 127.0.0.1:8000 在监听。
2. 健康检查：curl -s http://127.0.0.1:8000/health —— 期望返回 JSON 且 status 为 "ok"。
3. 生成 1 秒测试音频（需要 ffmpeg）：ffmpeg -y -f lavfi -i sine=frequency=440:duration=1 probe.wav
4. 转写探测：curl -s -X POST http://127.0.0.1:8000/v1/audio/transcriptions -F file=@probe.wav -F response_format=verbose_json -F model=MOSS-Transcribe-Diarize
   期望 HTTP 200 且返回 JSON（至少含 text）。再拿一段真实多人对话验证：segments 应带 speaker 与 start/end；要支持声纹时 speaker_profiles 应含 embedding 与 embedding_model。

三、接入 Stand（这一步需要在 Stand 界面手动完成，Stand 没有自动注册引擎的接口）
1. 在 Stand 打开「设置」，进入「通用」分组里的「录音转写引擎」，点「添加引擎」。
2. 填写：名称（如 本地 MOSS）；协议类型选「OpenAI 兼容」；接口地址填 http://127.0.0.1:8000/v1/audio/transcriptions；模型名填 MOSS-Transcribe-Diarize（按服务实际模型名，留空则 Stand 不发送 model 字段）；API Key 本地自用留空；用途选「默认引擎」；点「保存」。
3. 在该引擎上点「测试连通」：成功会显示「已连通」与耗时。若健康检查拿到可解析读数，能力来源是健康检查（voiceprint_model 非空会点亮「声纹」，分说话人/时间戳/术语表按协议默认能力）；若两处 health 都拿不到读数，Stand 改发 0.3 秒静音短音频探测，并提示能力读数为短探结果。
4. 验证转写：在 Stand 录音面板导入一段录音，确认文稿出现说话人（如 S01、S02）、时间戳与逐句文本。
5. 可选：在声纹窗登记声纹（默认相似度阈值 0.6、最短说话 30 秒，可在声纹设置里调整）。

四、当前限制（请如实告知用户）
- Stand 不会安装或启动 MOSS；MOSS 模型与运行环境需要先在本机准备好。如果本机没有 MOSS 模型文件或部署方式不确定，请先向用户确认模型路径，不要编造下载地址。
- 引擎配置只能在 Stand 界面手动填写（或带登录凭据调用 Stand 的 /api/recording-engines 接口），不能由本提示词自动完成。
- Stand 不发送 language；hotwords 来自导入录音时填写的热词以及所关联项目的术语表。`;

const EN_PROMPT = `Deploy a local MOSS service on this machine for Stand recording transcription, implement it to the contract below, and verify it. Stand connects to local MOSS through the "OpenAI compatible" protocol; Stand does not install or start MOSS, and it has no unauthenticated API to register an engine automatically.

1. Service contract (must match Stand's current implementation; do not rename fields)
1.1 Transcription endpoint: POST http://127.0.0.1:8000/v1/audio/transcriptions
   - Port 8000 is only the example address; Stand accepts any full http:// or https:// endpoint URL. If you change host or port, update "Endpoint" in Stand accordingly.
   - Request: multipart/form-data with these fields:
     - file: audio file. Stand passes through wav / flac / ogg / mp3; m4a / aac / webm are first transcoded by ffmpeg on the Stand machine to 16 kHz mono WAV before upload.
     - response_format: always "verbose_json".
     - model: sent only when the engine's "Model" field in Stand is filled; local example: MOSS-Transcribe-Diarize.
     - hotwords: comma-separated term list, optional (Stand sends at most 500 items).
     - language: Stand does not send it today; ignore it.
   - Auth: Authorization: Bearer <key> is sent only when an API key is configured on the Stand engine; a local service may skip auth.
1.2 Response: HTTP 200, application/json, verbose_json shape:
   {"text":"full text","duration":12.3,"segments":[{"start":0.0,"end":3.2,"speaker":"S01","text":"..."}],"speaker_profiles":[{"speaker":"S01","speech_s":3.2,"embedding":[0.1,0.2],"embedding_model":"voiceprint model id"}],"truncated":false}
   - Multi-speaker / diarization: every segment must carry a non-empty speaker (e.g. S01, S02). Stand uses it to detect and display the diarization capability.
   - Timestamps: numeric start / end in seconds per segment.
   - Voiceprint (optional): voiceprint registration and matching are enabled only when speaker_profiles is non-empty. When no voiceprint model exists, return an empty array []. Each profile needs speaker, embedding (non-empty number array) and embedding_model (non-empty string); speech_s is optional.
   - Plain text or missing segments / speaker still succeeds, but Stand degrades to unknown speaker and no timestamps.
   - truncated=true is treated as a failure; return HTTP 413 when audio exceeds the duration limit; return 401 or 403 on auth failure; other non-200 responses surface as HTTP errors.
1.3 Health check: GET http://127.0.0.1:8000/health
   - Stand tries <base>/health first, where <base> is the endpoint minus trailing /audio/transcriptions (or /transcriptions), e.g. http://127.0.0.1:8000/v1/health; if no readout, it tries the site origin <scheme://host:port>/health, e.g. http://127.0.0.1:8000/health.
   - JSON: {"status":"ok","voiceprint_model":"voiceprint model id or null","max_duration_s":14400}
   - status "ok" means healthy; a non-empty voiceprint_model means voiceprint is supported (null or missing means unsupported); max_duration_s is the per-file duration limit in seconds. Stand's duration precheck defaults to 14400 seconds (4 hours) when the engine has no configured limit.

2. Post-deploy self-check (run every step and paste the results)
2.1 Start the service and confirm 127.0.0.1:8000 is listening.
2.2 Health: curl -s http://127.0.0.1:8000/health — expect JSON with status "ok".
2.3 Create a 1-second probe clip (requires ffmpeg): ffmpeg -y -f lavfi -i sine=frequency=440:duration=1 probe.wav
2.4 Transcription probe: curl -s -X POST http://127.0.0.1:8000/v1/audio/transcriptions -F file=@probe.wav -F response_format=verbose_json -F model=MOSS-Transcribe-Diarize
   Expect HTTP 200 with JSON containing text. Then test a real multi-speaker clip: segments should include speaker and start/end; for voiceprint support speaker_profiles should include embedding and embedding_model.

3. Connect Stand (manual step in the Stand UI; Stand has no unauthenticated engine-registration API)
3.1 In Stand open Settings, then "Recording transcription engines" in the General group, and choose "Add engine".
3.2 Fill in: Name (e.g. Local MOSS); Protocol "OpenAI compatible"; Endpoint http://127.0.0.1:8000/v1/audio/transcriptions; Model MOSS-Transcribe-Diarize (use the service's actual model name; leave blank and Stand omits the model field); API key blank for local use; Role "Default engine"; then Save.
3.3 Click "Test connection" on that engine. Success shows the connected state and latency. When the health check returns a parsable readout, the capability source is health (non-empty voiceprint_model enables voiceprint; diarization/timestamps/terms use protocol defaults); if both health URLs give no readout, Stand sends a 0.3-second silent short-audio probe and labels the result as probe-based.
3.4 Verify transcription: import a recording in Stand's recording panel and confirm the transcript shows speakers (e.g. S01, S02), timestamps and per-segment text.
3.5 Optional: register voiceprints in the voiceprint dialog (default similarity threshold 0.6, minimum speech 30 seconds; adjustable in voiceprint settings).

4. Current limitations (state them honestly to the user)
- Stand does not install or start MOSS; the MOSS model and runtime must already be prepared locally. If the model files or deployment method are unknown, ask the user for the model path; do not invent download URLs.
- Engine configuration must be filled in manually in the Stand UI (or via Stand's /api/recording-engines API with login credentials); this prompt cannot do it automatically.
- Stand does not send language; hotwords come from hotwords entered at import time plus the associated project's term list.`;

/**
 * 当前语言的可复制部署提示词（zh 开头 ⇒ 中文；其它 ⇒ 英文）。
 * @param {string|null|undefined} locale
 * @returns {string}
 */
export function localMossDeployPrompt(locale) {
  const raw = String(locale ?? '').trim().toLowerCase();
  return !raw || raw.startsWith('zh') ? ZH_PROMPT : EN_PROMPT;
}

export const MOSS_DEPLOY_PROMPT_ZH = ZH_PROMPT;
export const MOSS_DEPLOY_PROMPT_EN = EN_PROMPT;
