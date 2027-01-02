// 用系统的 WKWebView（和 Safari 同一个内核）打开网页，量 GPU 能耗、合成层、每帧间隔。
// 用法：wk bench <名字> | wk layers <名字> | wk gpu <名字> <每段秒数> <轮数> [只跑名字里带这个字的]
import Cocoa
import WebKit

// ---- GPU 能耗：IOReport，不需要管理员权限 ----
final class GPUEnergy {
  typealias Copy = @convention(c) (CFString?, CFString?, UInt64, UInt64, UInt64) -> Unmanaged<CFMutableDictionary>?
  typealias Sub = @convention(c) (UnsafeRawPointer?, CFMutableDictionary, UnsafeMutablePointer<Unmanaged<CFMutableDictionary>?>, UInt64, UnsafeRawPointer?) -> OpaquePointer?
  typealias Samp = @convention(c) (OpaquePointer, CFMutableDictionary, UnsafeRawPointer?) -> Unmanaged<CFDictionary>?
  typealias Delta = @convention(c) (CFDictionary, CFDictionary, UnsafeRawPointer?) -> Unmanaged<CFDictionary>?
  typealias Str = @convention(c) (CFDictionary) -> Unmanaged<CFString>?
  typealias Val = @convention(c) (CFDictionary, UnsafeMutablePointer<Int32>?) -> Int64
  let h = dlopen("/usr/lib/libIOReport.dylib", RTLD_NOW)
  func f<T>(_ n: String, _ t: T.Type) -> T { unsafeBitCast(dlsym(h, n)!, to: t) }
  var sub: OpaquePointer, ch: CFMutableDictionary
  init() {
    let h = self.h
    let copy = unsafeBitCast(dlsym(h, "IOReportCopyChannelsInGroup")!, to: Copy.self)
    let mk = unsafeBitCast(dlsym(h, "IOReportCreateSubscription")!, to: Sub.self)
    let all = copy("Energy Model" as CFString, nil, 0, 0, 0)!.takeRetainedValue()
    var out: Unmanaged<CFMutableDictionary>?
    sub = mk(nil, all, &out, 0, nil)!
    ch = out!.takeUnretainedValue()
  }
  func sample() -> CFDictionary { f("IOReportCreateSamples", Samp.self)(sub, ch, nil)!.takeRetainedValue() }
  // 返回 [通道名: 毫焦]，只要 GPU 的
  func mJ(_ a: CFDictionary, _ b: CFDictionary) -> [String: Double] {
    let d = f("IOReportCreateSamplesDelta", Delta.self)(a, b, nil)!.takeRetainedValue() as NSDictionary
    var r: [String: Double] = [:]
    for it in (d["IOReportChannels"] as? [NSDictionary]) ?? [] {
      let c = it as CFDictionary
      let name = f("IOReportChannelGetChannelName", Str.self)(c)?.takeUnretainedValue() as String? ?? ""
      guard name.contains("GPU") else { continue }
      let unit = (f("IOReportChannelGetUnitLabel", Str.self)(c)?.takeUnretainedValue() as String? ?? "").trimmingCharacters(in: .whitespaces)
      let v = Double(f("IOReportSimpleGetIntegerValue", Val.self)(c, nil))
      r[name] = unit == "nJ" ? v / 1e6 : unit == "uJ" ? v / 1e3 : v
    }
    return r
  }
}

func describe(_ l: CALayer, _ depth: Int, _ out: inout [String], _ stat: inout [String: Double]) {
  let b = l.bounds.size
  var t: [String] = []
  let cls = String(describing: type(of: l))
  if cls.contains("Backdrop") || (l.filters?.isEmpty == false) || (l.backgroundFilters?.isEmpty == false) { t.append("滤镜:\(l.filters?.count ?? 0)/\(l.backgroundFilters?.count ?? 0)"); stat["滤镜层", default: 0] += 1 }
  if l.mask != nil { t.append("遮罩"); stat["遮罩层", default: 0] += 1 }
  if l.masksToBounds { t.append("裁切"); if l.cornerRadius > 0 { stat["圆角裁切层", default: 0] += 1 } }
  if l.cornerRadius > 0 { t.append("圆角\(Int(l.cornerRadius))") }
  if l.opacity < 1 { t.append("透明\(l.opacity)") }
  if l.isHidden { t.append("隐藏") }
  if l.shadowOpacity > 0 { t.append("阴影") }
  if let k = l.animationKeys(), !k.isEmpty { t.append("动画\(k)") }
  if l.contents != nil { t.append("有画面"); stat["有画面的层", default: 0] += 1; stat["画面 MB", default: 0] += Double(b.width * b.height * l.contentsScale * l.contentsScale * 4) / 1_048_576 }
  stat["总层数", default: 0] += 1
  out.append(String(repeating: " ", count: depth) + "\(cls) \(l.name ?? "") \(Int(b.width))x\(Int(b.height)) " + t.joined(separator: " "))
  for s in l.sublayers ?? [] { describe(s, depth + 1, &out, &stat) }
}

final class App: NSObject, NSApplicationDelegate, WKNavigationDelegate {
  var win: NSWindow!, web: WKWebView!
  let a = CommandLine.arguments
  func applicationDidFinishLaunching(_ n: Notification) {
    win = NSWindow(contentRect: NSRect(x: 60, y: 60, width: 393, height: 800), styleMask: [.titled], backing: .buffered, defer: false)
    win.title = "小猪测速（跑完自动关）"
    web = WKWebView(frame: win.contentView!.bounds, configuration: WKWebViewConfiguration())
    web.autoresizingMask = [.width, .height]; web.navigationDelegate = self
    win.contentView!.addSubview(web); win.level = .floating; win.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
    web.load(URLRequest(url: URL(string: "http://localhost:8123/\(a[2])/index.html")!))
  }
  func js(_ s: String) async throws -> Any? { try await web.callAsyncJavaScript(s, arguments: [:], in: nil, contentWorld: .page) }
  func webView(_ w: WKWebView, didFinish nav: WKNavigation!) { Task { @MainActor in do { try await go() } catch { print("出错", error) }; exit(0) } }
  @MainActor func tree(_ title: String, full: Bool) {
    var out: [String] = [], st: [String: Double] = [:]
    describe(web.layer!, 0, &out, &st)
    print("== \(title)", st.sorted { $0.key < $1.key }.map { "\($0.key)=\(($0.value * 10).rounded() / 10)" }.joined(separator: "  "))
    if full { print(out.joined(separator: "\n")) }
  }
  @MainActor func go() async throws {
    switch a[1] {
    case "bench":
      print(try await js("const r=await runBench(5); return Object.entries(r).map(([k,v])=>k+' '+JSON.stringify(v)).join('\\n')") as Any? ?? "")
    case "layers":
      _ = try await js("return await prep()"); tree("首页", full: true)
      _ = try await js("document.querySelector('#voiceOpenBtn').click(); await new Promise(r=>setTimeout(r,180)); return 1"); tree("面板正在打开", full: true)
      try await Task.sleep(nanoseconds: 900_000_000); tree("面板开着", full: true)
    default:
      let secs = Double(a[3])!, rounds = Int(a[4])!, only = a.count > 5 ? a[5] : ""
      let e = GPUEnergy()
      _ = try await js("return await prep()")
      let noBd = "*,*::before,*::after{-webkit-backdrop-filter:none!important;backdrop-filter:none!important}"
      let noWig = ".voice-fab img,.pig-inner,.vc-pig img{animation:none!important}"
      let cases: [(String, String, String)] = [
        ("首页 静止/原样", "idle", ""), ("首页 静止/小猪不摇", "idle", noWig), ("首页 静止/没有毛玻璃", "idle", noBd), ("首页 静止/不摇也没毛玻璃", "idle", noWig + noBd),
        ("面板开着/原样", "openidle", ""), ("面板开着/小猪不摇", "openidle", noWig), ("面板开着/没有毛玻璃", "openidle", noBd),
        ("开关面板/原样", "openclose", ""), ("开关面板/没有毛玻璃", "openclose", noBd), ("开关面板/不摇", "openclose", noWig),
        ("开关面板/没有 120 小点", "openclose", ".vc-hz{display:none!important}"),
        ("开关面板/遮罩不整层淡入淡出", "openclose", "#voiceSheet,#voiceSheet.closing{animation:none!important}"),
        ("开关面板/没有大圆角底", "openclose", ".vc-bg{overflow:visible!important;border-radius:0!important}.vc-bg i{box-shadow:none!important}"),
        ("切换键盘语音/原样", "mode", ""), ("切换键盘语音/没有毛玻璃", "mode", noBd), ("切换键盘语音/没有 120 小点", "mode", ".vc-hz{display:none!important}"),
        ("滚动首页/原样", "scroll", ""), ("滚动首页/没有毛玻璃", "scroll", noBd),
      ].filter { only.isEmpty || $0.0.contains(only) }
      var r: [String: [Double]] = [:]
      for i in 0..<rounds { for c in (i % 2 == 0 ? cases : cases.reversed()) {
        let s0 = e.sample(), t0 = Date()
        let q = c.2.replacingOccurrences(of: "'", with: "\"")
        _ = try await js("return await loop('\(c.1)', '\(q)', \(Int(secs * 1000)))")
        let m = e.mJ(s0, e.sample())
        r[c.0, default: []].append((m["GPU Energy"] ?? m.values.max() ?? -1) / Date().timeIntervalSince(t0))
      } }
      for c in cases { let v = r[c.0]!.sorted(); print(c.0, " GPU 毫瓦 中位", Int(v[v.count / 2]), " 各轮", v.map { Int($0) }) }
    }
  }
}
setvbuf(stdout, nil, _IOLBF, 0)
let app = NSApplication.shared; let d = App(); app.delegate = d; app.setActivationPolicy(.regular); app.run()
