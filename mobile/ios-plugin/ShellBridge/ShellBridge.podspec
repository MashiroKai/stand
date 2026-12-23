Pod::Spec.new do |s|
  s.name = 'ShellBridge'
  s.version = '0.1.0'
  s.summary = 'Stand mobile shell host bridge (info / probe / checkUpdate)'
  s.description = <<-DESC
    Stand 手机端壳的宿主桥：info（壳版本）、probe（原生 GET /api/health，绕开 CORS）、
    checkUpdate（原生 POST /api/update/client-check，kind=mobile-client）。
    与 Android 侧 ShellBridgePlugin.java 同一契约。
  DESC
  s.license = { 'type' => 'MIT' }
  s.homepage = 'https://mystand.space'
  s.author = 'Stand'
  s.source = { :path => '.' }
  s.source_files = 'Sources/**/*.{swift,h,m}'
  s.dependency 'Capacitor'
  s.swift_version = '5.1'
  s.ios.deployment_target = '15.0'
  # 壳桥必须静态并入宿主主二进制：动态 framework 形态下 Capacitor 的插件注册
  # 不可见，启动会退回「浏览器开发模式」（2026-12-22 上午装机首屏连不上的根因之一）。
  s.static_framework = true
end
