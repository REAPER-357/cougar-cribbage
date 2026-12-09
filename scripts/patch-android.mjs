// Android patches for Cougar Cribbage. Safe to re-run (idempotent).
//  - manifest: permissions + cleartext (the LAN host serves http/ws on Wi-Fi)
//  - LanHostPlugin.java: tiny HTTP + WebSocket server so a phone can host a game
//  - MainActivity.java: registers the plugin
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const JAVA = String.raw`package __PKG__;

import android.view.WindowManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/** Cougar Cribbage LAN host: serves the app's web files over HTTP and relays WebSocket text messages. */
@CapacitorPlugin(name = "LanHost")
public class LanHostPlugin extends Plugin {
    private static final String GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final int MAX_CLIENTS = 12;

    private volatile ServerSocket server;
    private volatile boolean running = false;
    private final Map<Integer, Client> clients = new ConcurrentHashMap<>();
    private int nextId = 1;

    private static class Client {
        final int id;
        final Socket socket;
        final OutputStream out;

        Client(int id, Socket s) throws IOException {
            this.id = id;
            this.socket = s;
            this.out = s.getOutputStream();
        }

        synchronized void send(int op, byte[] p) throws IOException {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            b.write(0x80 | op);
            if (p.length < 126) {
                b.write(p.length);
            } else if (p.length < 65536) {
                b.write(126);
                b.write(p.length >> 8);
                b.write(p.length & 0xff);
            } else {
                b.write(127);
                for (int i = 7; i >= 0; i--) b.write((int) (((long) p.length >> (8 * i)) & 0xff));
            }
            b.write(p, 0, p.length);
            out.write(b.toByteArray());
            out.flush();
        }

        void close() {
            try { socket.close(); } catch (IOException ignored) { }
        }
    }

    private synchronized int newId() { return nextId++; }

    @PluginMethod
    public void start(PluginCall call) {
        stopServer();
        int port = call.getInt("port", 8765);
        ServerSocket ss = null;
        for (int p = port; p < port + 20 && ss == null; p++) {
            try {
                ss = new ServerSocket();
                ss.setReuseAddress(true);
                ss.bind(new java.net.InetSocketAddress(p));
            } catch (IOException e) {
                try { if (ss != null) ss.close(); } catch (IOException ignored) { }
                ss = null;
            }
        }
        if (ss == null) { call.reject("Could not open a port"); return; }
        server = ss;
        running = true;
        final ServerSocket fss = ss;
        new Thread(() -> acceptLoop(fss), "lan-accept").start();
        JSObject res = new JSObject();
        res.put("port", ss.getLocalPort());
        res.put("addresses", addresses());
        call.resolve(res);
    }

    @PluginMethod
    public void stop(PluginCall call) { stopServer(); call.resolve(); }

    @PluginMethod
    public void send(PluginCall call) {
        Integer id = call.getInt("id");
        String data = call.getString("data");
        Client c = id == null ? null : clients.get(id);
        if (c != null && data != null) {
            try { c.send(1, data.getBytes(StandardCharsets.UTF_8)); } catch (IOException e) { dropClient(c); }
        }
        call.resolve();
    }

    @PluginMethod
    public void broadcast(PluginCall call) {
        String data = call.getString("data");
        if (data != null) {
            byte[] b = data.getBytes(StandardCharsets.UTF_8);
            for (Client c : new ArrayList<>(clients.values())) {
                try { c.send(1, b); } catch (IOException e) { dropClient(c); }
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void kick(PluginCall call) {
        Integer id = call.getInt("id");
        Client c = id == null ? null : clients.get(id);
        if (c != null) dropClient(c);
        call.resolve();
    }

    @PluginMethod
    public void keepAwake(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getActivity().runOnUiThread(() -> {
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() { stopServer(); }

    private JSArray addresses() {
        List<String> wlan = new ArrayList<>();
        List<String> other = new ArrayList<>();
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (a instanceof Inet4Address && a.isSiteLocalAddress()) {
                        String n = ni.getName() == null ? "" : ni.getName();
                        if (n.startsWith("wlan") || n.startsWith("ap") || n.startsWith("swlan")) wlan.add(a.getHostAddress());
                        else other.add(a.getHostAddress());
                    }
                }
            }
        } catch (Exception ignored) { }
        JSArray arr = new JSArray();
        for (String s : wlan) arr.put(s);
        for (String s : other) arr.put(s);
        return arr;
    }

    private void stopServer() {
        running = false;
        ServerSocket s = server;
        server = null;
        if (s != null) { try { s.close(); } catch (IOException ignored) { } }
        for (Client c : new ArrayList<>(clients.values())) c.close();
        clients.clear();
    }

    private void acceptLoop(ServerSocket ss) {
        while (running && !ss.isClosed()) {
            try {
                final Socket s = ss.accept();
                s.setTcpNoDelay(true);
                new Thread(() -> handle(s), "lan-conn").start();
            } catch (IOException e) {
                if (!running) return;
            }
        }
    }

    private void handle(Socket s) {
        try {
            BufferedInputStream in = new BufferedInputStream(s.getInputStream());
            String head = readHead(in);
            if (head == null) { s.close(); return; }
            String[] lines = head.split("\r\n");
            String[] first = lines[0].split(" ");
            String path = first.length > 1 ? first[1] : "/";
            Map<String, String> h = new HashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int c = lines[i].indexOf(':');
                if (c > 0) h.put(lines[i].substring(0, c).trim().toLowerCase(), lines[i].substring(c + 1).trim());
            }
            if ("websocket".equalsIgnoreCase(h.get("upgrade")) && h.get("sec-websocket-key") != null) {
                websocket(s, in, h.get("sec-websocket-key"));
            } else {
                serveStatic(s, path);
                s.close();
            }
        } catch (Exception e) {
            try { s.close(); } catch (IOException ignored) { }
        }
    }

    private String readHead(InputStream in) throws IOException {
        StringBuilder sb = new StringBuilder();
        int b;
        while ((b = in.read()) >= 0) {
            sb.append((char) b);
            int n = sb.length();
            if (n > 8192) return null;
            if (n >= 4 && sb.charAt(n - 1) == '\n' && sb.charAt(n - 2) == '\r' && sb.charAt(n - 3) == '\n' && sb.charAt(n - 4) == '\r') {
                return sb.toString();
            }
        }
        return null;
    }

    private void serveStatic(Socket s, String path) throws IOException {
        OutputStream out = s.getOutputStream();
        int q = path.indexOf('?');
        if (q >= 0) path = path.substring(0, q);
        if (path.isEmpty() || path.equals("/")) path = "/index.html";
        byte[] body = null;
        if (!path.contains("..")) {
            try (InputStream a = getContext().getAssets().open("public" + path)) {
                body = readAll(a);
            } catch (IOException e) {
                body = null;
            }
        }
        String head;
        if (body == null) {
            body = "Not found".getBytes(StandardCharsets.UTF_8);
            head = "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n";
        } else {
            head = "HTTP/1.1 200 OK\r\nContent-Type: " + mime(path) + "\r\nContent-Length: " + body.length
                    + "\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n";
        }
        out.write(head.getBytes(StandardCharsets.UTF_8));
        out.write(body);
        out.flush();
    }

    private static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        return bo.toByteArray();
    }

    private static String mime(String p) {
        String l = p.toLowerCase();
        if (l.endsWith(".html")) return "text/html; charset=utf-8";
        if (l.endsWith(".js")) return "text/javascript; charset=utf-8";
        if (l.endsWith(".css")) return "text/css; charset=utf-8";
        if (l.endsWith(".json") || l.endsWith(".webmanifest")) return "application/json; charset=utf-8";
        if (l.endsWith(".png")) return "image/png";
        if (l.endsWith(".svg")) return "image/svg+xml";
        if (l.endsWith(".ico")) return "image/x-icon";
        return "application/octet-stream";
    }

    private void websocket(Socket s, BufferedInputStream in, String key) throws Exception {
        if (clients.size() >= MAX_CLIENTS) { s.close(); return; }
        String accept = android.util.Base64.encodeToString(
                MessageDigest.getInstance("SHA-1").digest((key + GUID).getBytes(StandardCharsets.UTF_8)),
                android.util.Base64.NO_WRAP);
        String resp = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n";
        s.getOutputStream().write(resp.getBytes(StandardCharsets.UTF_8));
        s.getOutputStream().flush();
        Client c = new Client(newId(), s);
        clients.put(c.id, c);
        JSObject o = new JSObject();
        o.put("id", c.id);
        o.put("event", "open");
        notifyListeners("client", o);
        try {
            wsLoop(c, in);
        } catch (IOException ignored) {
        } finally {
            dropClient(c);
        }
    }

    private void dropClient(Client c) {
        if (clients.remove(c.id) != null) {
            c.close();
            JSObject o = new JSObject();
            o.put("id", c.id);
            o.put("event", "close");
            notifyListeners("client", o);
        }
    }

    private static void readFully(InputStream in, byte[] b) throws IOException {
        int off = 0;
        while (off < b.length) {
            int n = in.read(b, off, b.length - off);
            if (n < 0) throw new IOException("eof");
            off += n;
        }
    }

    private void wsLoop(Client c, InputStream in) throws IOException {
        ByteArrayOutputStream msg = new ByteArrayOutputStream();
        int msgOp = 0;
        while (running) {
            int b0 = in.read();
            int b1 = in.read();
            if (b0 < 0 || b1 < 0) return;
            boolean fin = (b0 & 0x80) != 0;
            int op = b0 & 0x0f;
            boolean masked = (b1 & 0x80) != 0;
            long len = b1 & 0x7f;
            if (len == 126) {
                len = ((in.read() & 0xff) << 8) | (in.read() & 0xff);
            } else if (len == 127) {
                len = 0;
                for (int i = 0; i < 8; i++) len = (len << 8) | (in.read() & 0xff);
            }
            if (len > 1000000L) return;
            byte[] mask = new byte[4];
            if (masked) readFully(in, mask);
            byte[] payload = new byte[(int) len];
            readFully(in, payload);
            if (masked) for (int i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
            if (op == 8) return;
            if (op == 9) { c.send(10, payload); continue; }
            if (op == 10) continue;
            if (op == 1 || op == 2) { msg.reset(); msgOp = op; }
            msg.write(payload, 0, payload.length);
            if (fin) {
                if (msgOp == 1) {
                    JSObject o = new JSObject();
                    o.put("id", c.id);
                    o.put("data", new String(msg.toByteArray(), StandardCharsets.UTF_8));
                    notifyListeners("message", o);
                }
                msg.reset();
            }
        }
    }
}
`;

function findFile(dir, name) {
  if (!existsSync(dir)) return null;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) {
      const r = findFile(p, name);
      if (r) return r;
    } else if (f === name) return p;
  }
  return null;
}

export function patchAndroid(root = "android") {
  if (!existsSync(root)) { console.log("patch-android: no android/ folder, skipping"); return; }

  // 1) Manifest: permissions + cleartext
  const mf = join(root, "app/src/main/AndroidManifest.xml");
  let m = readFileSync(mf, "utf8");
  const perms = [
    "android.permission.INTERNET",
    "android.permission.ACCESS_NETWORK_STATE",
    "android.permission.ACCESS_WIFI_STATE",
  ];
  let changed = false;
  for (const p of perms) {
    if (!m.includes(`android:name="${p}"`)) {
      m = m.replace(/<application/, `<uses-permission android:name="${p}" />\n    <application`);
      changed = true;
    }
  }
  if (!/android:usesCleartextTraffic=/.test(m)) {
    m = m.replace(/<application/, '<application android:usesCleartextTraffic="true"');
    changed = true;
  }
  if (changed) writeFileSync(mf, m);

  // 2) MainActivity + plugin
  const javaRoot = join(root, "app/src/main/java");
  const mainPath = findFile(javaRoot, "MainActivity.java");
  if (!mainPath) { console.log("patch-android: MainActivity.java not found"); return; }
  let main = readFileSync(mainPath, "utf8");
  const pkg = (main.match(/^\s*package\s+([\w.]+)\s*;/m) || [])[1];
  if (!pkg) { console.log("patch-android: cannot read package name"); return; }
  const pluginPath = join(mainPath, "..", "LanHostPlugin.java");
  const javaSrc = JAVA.replace("__PKG__", pkg);
  if (!existsSync(pluginPath) || readFileSync(pluginPath, "utf8") !== javaSrc) writeFileSync(pluginPath, javaSrc);

  if (!main.includes("registerPlugin(LanHostPlugin.class)")) {
    if (/extends\s+BridgeActivity\s*\{\s*\}/.test(main)) {
      main = main.replace(
        /extends\s+BridgeActivity\s*\{\s*\}/,
        "extends BridgeActivity {\n    @Override\n    public void onCreate(android.os.Bundle savedInstanceState) {\n        registerPlugin(LanHostPlugin.class);\n        super.onCreate(savedInstanceState);\n    }\n}"
      );
    } else if (/super\.onCreate\(/.test(main)) {
      main = main.replace(/(\s*)super\.onCreate\(/, "$1registerPlugin(LanHostPlugin.class);$1super.onCreate(");
    } else {
      main = main.replace(
        /extends\s+BridgeActivity\s*\{/,
        "extends BridgeActivity {\n    @Override\n    public void onCreate(android.os.Bundle savedInstanceState) {\n        registerPlugin(LanHostPlugin.class);\n        super.onCreate(savedInstanceState);\n    }\n"
      );
    }
    writeFileSync(mainPath, main);
  }
  console.log("OK  android patches applied (manifest, LanHostPlugin, MainActivity)");
}

// Allow: node scripts/patch-android.mjs
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) patchAndroid();
