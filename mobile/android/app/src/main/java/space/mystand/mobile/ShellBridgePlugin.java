package space.mystand.mobile;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

import org.json.JSONObject;
import org.json.JSONTokener;

/**
 * Stand shell bridge (宿主桥).
 *
 * Contract (design note 2026-12-18 约束10c — semantic names, plain JSON in/out,
 * natively implementable on every shell; desktop counterpart probes natively too,
 * so LAN engines are reachable without CORS):
 *
 *   info()                                 -> {appVersion, build, platform, kind}
 *   probe({url})                           -> {ok:true, health:{...}} | {ok:false, error}
 *                                             native GET <url>/api/health
 *   checkUpdate({server, version, platform}) -> {status, json:{...}} | {error}
 *                                             native POST <server>/api/update/client-check
 *                                             body {kind:"mobile-client", version, platform}
 *                                             (stage-1 ② contract; 403 = credential-required)
 */
@CapacitorPlugin(name = "ShellBridge")
public class ShellBridgePlugin extends Plugin {

    private static final int TIMEOUT_MS = 4000;
    private static final String KIND = "mobile-client";
    private static final String PLATFORM = "android";
    private static final String CLIENT_HEADER = "X-Nf-Client-Version";

    @PluginMethod
    public void info(PluginCall call) {
        JSObject out = new JSObject();
        String version = "0.0.0";
        long build = 0;
        try {
            Context ctx = getContext();
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            if (pi.versionName != null) version = pi.versionName;
            build = Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception ignored) {
            // keep placeholders; the launcher page falls back to its baked-in version
        }
        out.put("appVersion", version);
        out.put("build", String.valueOf(build));
        out.put("platform", PLATFORM);
        out.put("kind", KIND);
        call.resolve(out);
    }

    @PluginMethod
    public void probe(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || url.trim().isEmpty()) {
            JSObject out = new JSObject();
            out.put("ok", false);
            out.put("error", "url is empty");
            call.resolve(out);
            return;
        }
        try {
            Response r = http(url.trim(), "/api/health", "GET", null, null);
            if (r.status < 200 || r.status >= 300) {
                JSObject out = new JSObject();
                out.put("ok", false);
                out.put("error", "HTTP " + r.status + (r.body.isEmpty() ? "" : (": " + abbreviate(r.body))));
                call.resolve(out);
                return;
            }
            Object parsed = new JSONTokener(r.body).nextValue();
            if (!(parsed instanceof JSONObject)) throw new IOException("health is not a JSON object");
            JSObject out = new JSObject();
            out.put("ok", true);
            out.put("health", JSObject.fromJSONObject((JSONObject) parsed));
            call.resolve(out);
        } catch (Exception e) {
            JSObject out = new JSObject();
            out.put("ok", false);
            out.put("error", String.valueOf(e.getMessage() == null ? e : e.getMessage()));
            call.resolve(out);
        }
    }

    @PluginMethod
    public void checkUpdate(PluginCall call) {
        String server = call.getString("server", "");
        String version = call.getString("version", "");
        String platform = call.getString("platform", PLATFORM);
        if (server == null || server.trim().isEmpty()) {
            JSObject out = new JSObject();
            out.put("error", "server is empty");
            call.resolve(out);
            return;
        }
        try {
            JSONObject payload = new JSONObject();
            payload.put("kind", KIND);
            payload.put("version", version == null ? "" : version);
            payload.put("platform", platform == null ? PLATFORM : platform);
            Response r = http(server.trim(), "/api/update/client-check", "POST",
                    payload.toString(), "application/json; charset=utf-8");
            JSObject out = new JSObject();
            out.put("status", r.status);
            try {
                Object parsed = new JSONTokener(r.body).nextValue();
                if (parsed instanceof JSONObject) {
                    out.put("json", JSObject.fromJSONObject((JSONObject) parsed));
                } else {
                    out.put("raw", abbreviate(r.body));
                }
            } catch (Exception parse) {
                out.put("raw", abbreviate(r.body));
            }
            call.resolve(out);
        } catch (Exception e) {
            JSObject out = new JSObject();
            out.put("status", 0);
            out.put("error", String.valueOf(e.getMessage() == null ? e : e.getMessage()));
            call.resolve(out);
        }
    }

    private static final class Response {
        final int status;
        final String body;
        Response(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }

    private static Response http(String base, String path, String method, String body, String contentType)
            throws IOException {
        String trimmed = base.replaceAll("/+$", "");
        HttpURLConnection conn = (HttpURLConnection) new URL(trimmed + path).openConnection();
        conn.setConnectTimeout(TIMEOUT_MS);
        conn.setReadTimeout(TIMEOUT_MS);
        conn.setRequestMethod(method);
        conn.setRequestProperty("Accept", "application/json");
        conn.setRequestProperty(CLIENT_HEADER, "mobile-shell");
        if (body != null) {
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", contentType);
            OutputStream os = conn.getOutputStream();
            try {
                os.write(body.getBytes(StandardCharsets.UTF_8));
            } finally {
                os.close();
            }
        }
        int status = conn.getResponseCode();
        return new Response(status, readAll(conn));
    }

    private static String readAll(HttpURLConnection conn) throws IOException {
        InputStream in;
        try {
            in = conn.getInputStream();
        } catch (IOException e) {
            in = conn.getErrorStream();
        }
        if (in == null) return "";
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        int n;
        try {
            while ((n = in.read(chunk)) > 0) buf.write(chunk, 0, n);
        } finally {
            in.close();
        }
        return new String(buf.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String abbreviate(String s) {
        String t = s == null ? "" : s.trim().replaceAll("\\s+", " ");
        return t.length() > 160 ? t.substring(0, 160) + "…" : t;
    }
}
