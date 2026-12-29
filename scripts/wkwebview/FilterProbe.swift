// Real macOS WKWebView host for local filter pixel regressions. No Safari automation.
import AppKit
import WebKit

final class Probe: NSObject, WKNavigationDelegate {
    let output: URL
    let view: WKWebView
    let window: NSWindow
    let cases = ["combined", "z-order", "nested-outset", "text-box-shadow", "bitmap-blur"]
    var results: [[String: Any]] = []
    var index = 0
    init(url: URL, output: URL) {
        self.output = output
        view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1100, height: 1000))
        window = NSWindow(contentRect: view.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        super.init()
        view.navigationDelegate = self
        window.contentView = view
        // Keep an actual window-backed view without activating or covering the user's app.
        window.setFrameOrigin(NSPoint(x: -1200, y: 0))
        window.orderBack(nil)
        view.load(URLRequest(url: url))
    }
    func fail(_ error: Error) -> Never {
        FileHandle.standardError.write(Data("WKWebView probe failed: \(error)\n".utf8))
        exit(1)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { fail(error) }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { print("WKWebView loaded fixture"); runCase() }
    func runCase() {
        if index == cases.count * 2 {
            do {
                let data = try JSONSerialization.data(withJSONObject: results, options: [.prettyPrinted, .sortedKeys])
                try data.write(to: output.appendingPathComponent("results.json"))
                print("PASS: real WKWebView captured \(results.count) native/canvas comparisons")
                window.close()
                exit(0)
            } catch { fail(error) }
        }
        print("WKWebView capture \(index + 1) / \(cases.count * 2)")
        let id = cases[index % cases.count]
        let requestedScale = index < cases.count ? 1 : 2
        view.callAsyncJavaScript("""
            // A detailed image keeps the nested PNG decoder busy after
            // the SVG filter image itself reports that it is ready.
            if (id === 'bitmap-blur') {
                const stage = document.createElement('div');
                stage.id = id;
                stage.className = 'stage';
                stage.style.cssText = 'width:768px;height:480px';
                const bitmap = document.createElement('canvas');
                bitmap.width = 768;
                bitmap.height = 480;
                const context = bitmap.getContext('2d');
                const pixels = context.createImageData(bitmap.width, bitmap.height);
                let seed = 3;
                for (let i = 0; i < pixels.data.length; i += 4) {
                    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
                    pixels.data[i] = 8 + ((seed >>> 24) & 31);
                    pixels.data[i + 1] = 92 + ((seed >>> 16) & 31);
                    pixels.data[i + 2] = 97 + ((seed >>> 8) & 31);
                    pixels.data[i + 3] = 255;
                }
                context.putImageData(pixels, 0, 0);
                const image = stage.appendChild(new Image());
                image.style.cssText = 'display:block;filter:blur(2px);opacity:0.5';
                image.src = bitmap.toDataURL();
                bitmap.width = 0;
                await image.decode();
                document.body.appendChild(stage);
            }
            const element = document.getElementById(id);
            element.scrollIntoView({block:'start'});
            await document.fonts.ready;
            const b = element.getBoundingClientRect();
            return {x:b.x, y:b.y, width:b.width, height:b.height};
            """, arguments: ["id": id], in: nil, in: .page) { result in
            switch result {
            case .failure(let error): self.fail(error)
            case .success(let value):
                guard let bounds = value as? [String: Double] else { self.fail(NSError(domain: "Invalid bounds", code: 1)) }
                let config = WKSnapshotConfiguration()
                config.rect = CGRect(x: bounds["x"]!, y: bounds["y"]!, width: bounds["width"]!, height: bounds["height"]!)
                config.snapshotWidth = NSNumber(value: bounds["width"]! * Double(requestedScale) / self.window.backingScaleFactor)
                self.view.takeSnapshot(with: config) { image, error in
                    if let error = error { self.fail(error) }
                    guard let tiff = image?.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff), let png = bitmap.representation(using: .png, properties: [:]) else { self.fail(NSError(domain: "Empty snapshot", code: 1)) }
                    let scale = Double(bitmap.pixelsWide) / bounds["width"]!
                    self.capture(id: id, scale: scale, native: png)
                }
            }
        }
    }
    func capture(id: String, scale: Double, native: Data) {
        view.callAsyncJavaScript("""
            const element = document.getElementById(id);
            const canvas = await html2canvas(element, {scale, backgroundColor:null, logging:false});
            if (id === 'bitmap-blur') element.remove();
            const context = document.createElement('canvas').getContext('2d');
            return {png:canvas.toDataURL(), width:canvas.width, height:canvas.height,
                userAgent:navigator.userAgent, canvasFilterAvailable:'filter' in context,
                leftoverIframes:document.querySelectorAll('.html2canvas-container').length};
            """, arguments: ["id": id, "scale": scale], in: nil, in: .page) { result in
            switch result {
            case .failure(let error): self.fail(error)
            case .success(let value):
                guard var row = value as? [String: Any], let encoded = row.removeValue(forKey: "png") as? String,
                    let png = Data(base64Encoded: String(encoded.split(separator: ",", maxSplits: 1)[1])) else { self.fail(NSError(domain: "Invalid canvas result", code: 1)) }
                row["id"] = id; row["scale"] = scale
                row["host"] = "macOS WKWebView"; row["os"] = ProcessInfo.processInfo.operatingSystemVersionString
                let prefix = "\(Int(scale))-\(id)"
                do {
                    try native.write(to: self.output.appendingPathComponent(prefix + "-native.png"))
                    try png.write(to: self.output.appendingPathComponent(prefix + "-capture.png"))
                } catch { self.fail(error) }
                self.results.append(row)
                self.index += 1
                self.runCase()
            }
        }
    }
}
let args = CommandLine.arguments
if args.count != 3 { print("Usage: FilterProbe URL OUTPUT_DIRECTORY"); exit(1) }
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let output = URL(fileURLWithPath: args[2], isDirectory: true)
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
let probe = Probe(url: URL(string: args[1])!, output: output)
DispatchQueue.main.asyncAfter(deadline: .now() + 90) { probe.fail(NSError(domain: "Probe timed out", code: 1)) }
app.run()
