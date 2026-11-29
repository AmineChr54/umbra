using System.Runtime.InteropServices;

namespace Umbra.Linux;

/// <summary>
/// GStreamer through its C API, in this process (it is already loaded with WebKitGTK): no child process, no command line.
/// Runs one pipeline description to its end (EOS) or first error, with a timeout and cancellation. Blocking: call off the UI thread.
/// </summary>
static partial class Gst
{
    const string Lib = "libgstreamer-1.0.so.0";
    const int StateNull = 1, StatePlaying = 4;
    const int MessageEos = 1, MessageError = 2;
    /// <summary>Offset of GstMessage.type: sizeof(GstMiniObject) on 64-bit, stable across GStreamer 1.x.</summary>
    const int MessageTypeOffset = 64;

    [LibraryImport(Lib)] private static partial int gst_init_check(IntPtr argc, IntPtr argv, out IntPtr error);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)] private static partial IntPtr gst_parse_launch(string description, out IntPtr error);
    [LibraryImport(Lib)] private static partial int gst_element_set_state(IntPtr element, int state);
    [LibraryImport(Lib)] private static partial IntPtr gst_element_get_bus(IntPtr element);
    [LibraryImport(Lib)] private static partial IntPtr gst_bus_timed_pop_filtered(IntPtr bus, ulong timeoutNs, int types);
    [LibraryImport(Lib)] private static partial void gst_message_parse_error(IntPtr message, out IntPtr error, out IntPtr debug);
    [LibraryImport(Lib)] private static partial void gst_mini_object_unref(IntPtr obj);
    [LibraryImport(Lib)] private static partial void gst_object_unref(IntPtr obj);
    [LibraryImport(Lib, StringMarshalling = StringMarshalling.Utf8)] private static partial IntPtr gst_element_factory_find(string name);
    [LibraryImport("libglib-2.0.so.0")] private static partial void g_error_free(IntPtr error);
    [LibraryImport("libglib-2.0.so.0")] private static partial void g_free(IntPtr p);

    [StructLayout(LayoutKind.Sequential)] struct GError { public uint Domain; public int Code; public IntPtr Message; }

    static readonly Lazy<bool> Initialized = new(() =>
    {
        try
        {
            if (gst_init_check(IntPtr.Zero, IntPtr.Zero, out var e) != 0) return true;
            Log.Write($"Timelapse: GStreamer did not start: {Free(e)}");
            return false;
        }
        catch (Exception ex) when (ex is DllNotFoundException or EntryPointNotFoundException) { return false; }
    });

    /// <summary>GStreamer is there and starts.</summary>
    public static bool Available => Initialized.Value;

    /// <summary>True when every named element is installed (a plugin may be missing, e.g. x264enc without the "ugly" set).</summary>
    public static bool Has(params string[] elements) => Available && elements.All(e =>
    {
        var f = gst_element_factory_find(e);
        if (f == IntPtr.Zero) return false;
        gst_object_unref(f);
        return true;
    });

    static string? Free(IntPtr error)
    {
        if (error == IntPtr.Zero) return null;
        var msg = Marshal.PtrToStringUTF8(Marshal.PtrToStructure<GError>(error).Message);
        g_error_free(error);
        return msg;
    }

    /// <summary>Runs the pipeline until it ends; throws <see cref="TimelapseException"/> on an error or the timeout, <see cref="OperationCanceledException"/> on cancel.</summary>
    public static void Run(string description, TimeSpan timeout, CancellationToken ct)
    {
        if (!Available) throw new TimelapseException("GStreamer is not available");
        var pipeline = gst_parse_launch(description, out var parseError);
        if (pipeline == IntPtr.Zero) throw new TimelapseException($"The video pipeline could not be built: {Free(parseError)}");
        Free(parseError); // a warning about the description when the pipeline was still built
        var bus = gst_element_get_bus(pipeline);
        try
        {
            gst_element_set_state(pipeline, StatePlaying);
            var deadline = DateTime.UtcNow + timeout;
            while (true)
            {
                ct.ThrowIfCancellationRequested();
                // One pop for both: the filter discards every message it doesn't match, so popping errors first lost the EOS.
                var msg = gst_bus_timed_pop_filtered(bus, 100_000_000UL /* 100 ms */, MessageError | MessageEos);
                if (msg != IntPtr.Zero)
                {
                    // GstMessage.type follows the 64-byte GstMiniObject header on 64-bit (x64 and arm64, the only builds).
                    var isError = (Marshal.ReadInt32(msg, MessageTypeOffset) & MessageError) != 0;
                    if (!isError) { gst_mini_object_unref(msg); return; }
                    gst_message_parse_error(msg, out var gerror, out var debug);
                    var text = Free(gerror);
                    if (debug != IntPtr.Zero) g_free(debug);
                    gst_mini_object_unref(msg);
                    throw new TimelapseException(text ?? "The video pipeline failed");
                }
                if (DateTime.UtcNow > deadline) throw new TimelapseException("The camera stopped answering");
            }
        }
        finally
        {
            gst_element_set_state(pipeline, StateNull); // the device (and its light) is released here
            if (bus != IntPtr.Zero) gst_object_unref(bus);
            gst_object_unref(pipeline);
        }
    }
}

/// <summary>
/// The xdg camera portal (org.freedesktop.portal.Camera): the desktop's own permission and in-use indicator, then a
/// PipeWire remote that only shows cameras. Used whenever the portal has a camera, also outside Flatpak (#363).
/// </summary>
static class CameraPortal
{
    const string Bus = "org.freedesktop.portal.Desktop", Path = "/org/freedesktop/portal/desktop", Iface = "org.freedesktop.portal.Camera";

    /// <summary>The portal is on the session bus and says a camera is present.</summary>
    public static bool CameraPresent()
    {
        try
        {
            using var r = DBus.Call(DBus.Session, Bus, Path, "org.freedesktop.DBus.Properties", "Get", $"({V.Str(Iface)}, {V.Str("IsCameraPresent")})", 2000);
            using var v = r[0];
            using var b = v.Unbox;
            return b.Bool;
        }
        catch (Exception ex) when (ex is DBusException or InvalidOperationException) { return false; }
    }

    static readonly object Gate = new();
    static Task<bool>? _access;

    /// <summary>
    /// Asks the portal for the camera once per run (the desktop may show its own prompt and remembers the answer).
    /// True when granted.
    /// </summary>
    public static Task<bool> AccessAsync()
    {
        lock (Gate) return _access ??= Ask();
    }

    static async Task<bool> Ask()
    {
        var bus = DBus.Session;
        var token = "umbra" + Guid.NewGuid().ToString("N")[..12];
        var sender = (DBus.UniqueName(bus) ?? "").TrimStart(':').Replace('.', '_');
        var request = $"/org/freedesktop/portal/desktop/request/{sender}/{token}";
        var answer = new TaskCompletionSource<bool>();
        // Subscribed before the call, so a fast answer is not missed.
        var sub = DBus.Subscribe(bus, Bus, "org.freedesktop.portal.Request", "Response", request, (_, v) =>
        {
            using var code = v[0];
            answer.TrySetResult(code.UInt == 0);
        });
        try
        {
            using var _ = await DBus.CallAsync(bus, Bus, Path, Iface, "AccessCamera", $"({V.Dict([("handle_token", V.Box(V.Str(token)))])},)", 10_000);
            var done = await Task.WhenAny(answer.Task, Task.Delay(TimeSpan.FromMinutes(2)));
            var granted = done == answer.Task && answer.Task.Result;
            if (!granted) lock (Gate) _access = null; // asked again on the next start
            return granted;
        }
        catch (DBusException ex)
        {
            Log.Write($"Timelapse: the camera portal refused: {ex.Message}");
            lock (Gate) _access = null;
            return false;
        }
        finally { DBus.Unsubscribe(bus, sub); }
    }

    /// <summary>A PipeWire remote showing the camera; the caller closes the descriptor.</summary>
    public static int OpenRemote() => DBus.CallTakingFd(DBus.Session, Bus, Path, Iface, "OpenPipeWireRemote", $"({V.Dict([])},)", 10_000);
}

/// <summary>
/// The Linux half of <see cref="TimelapseService"/> (Core): the webcam through the camera portal (or V4L2 where there is
/// no portal, never in a Flatpak) and the MP4 render with GStreamer's x264, all in this process. Each still opens the
/// camera and closes it right after, so its light is off between stills. No page ever gets a frame or a path.
/// </summary>
sealed partial class LinuxCamera : ITimelapseCamera
{
    [LibraryImport("libc", SetLastError = true)] private static partial int close(int fd);

    /// <summary>Debug builds only: UMBRA_TEST_CAMERA=pattern uses GStreamer's test pattern (the headless camera test).</summary>
    static bool TestPattern
    {
        get
        {
#if DEBUG
            return Environment.GetEnvironmentVariable("UMBRA_TEST_CAMERA") == "pattern";
#else
            return false;
#endif
        }
    }

    bool _portal;
    string? _device;

    /// <summary>Why the camera can't work here, or null when it can (GStreamer elements, then a camera source).</summary>
    public static string? Unavailable()
    {
        if (!Gst.Available) return "The camera is not available on this system (GStreamer is missing)";
        if (!Gst.Has(CameraPipelines.Required)) return "The camera is not available on this system (GStreamer's x264 encoder or another plugin is missing)";
        if (TestPattern) return Gst.Has("videotestsrc") ? null : "The camera is not available on this system (no test source)";
        if (Gst.Has("pipewiresrc") && CameraPortal.CameraPresent()) return null;
        if (LinuxAppPaths.IsFlatpak(File.Exists)) return "No camera was found";
        if (Gst.Has("v4l2src") && Device() is not null) return null;
        return "No camera was found";
    }

    static string? Device()
    {
        try { return CameraPipelines.FirstDevice(Directory.GetFiles("/dev", "video*").Select(System.IO.Path.GetFileName)!); }
        catch (Exception) { return null; }
    }

    public async Task OpenAsync(CancellationToken ct)
    {
        if (TestPattern) return;
        if (Gst.Has("pipewiresrc") && CameraPortal.CameraPresent())
        {
            if (!await CameraPortal.AccessAsync().WaitAsync(ct)) throw new UnauthorizedAccessException("The system did not allow the camera");
            _portal = true;
            return;
        }
        if (LinuxAppPaths.IsFlatpak(File.Exists)) throw new TimelapseException("No camera was found");
        _device = Device() ?? throw new TimelapseException("No camera was found");
    }

    public Task CaptureAsync(string jpegPath, CancellationToken ct) => Task.Run(() =>
    {
        var fd = -1;
        try
        {
            CameraSource source = TestPattern ? new CameraSource.TestPattern()
                : _portal ? new CameraSource.Portal(fd = CameraPortal.OpenRemote())
                : new CameraSource.Device(_device ?? throw new TimelapseException("The camera is not open"));
            Gst.Run(CameraPipelines.Still(source, jpegPath), TimeSpan.FromSeconds(20), ct);
            if (!File.Exists(jpegPath)) throw new TimelapseException("The camera gave no picture");
        }
        finally { if (fd >= 0) close(fd); }
    }, ct);

    public void Dispose() { } // nothing stays open between stills

    /// <summary>The stills as an MP4 at the plan's frame rate: rendered next to them, then moved into the user's folder without overwriting.</summary>
    public static Task RenderMp4Async(IReadOnlyList<string> frames, TimelapsePlan plan, string output, CancellationToken ct) => Task.Run(() =>
    {
        var dir = System.IO.Path.GetDirectoryName(frames[0])!;
        var temp = System.IO.Path.Combine(dir, "render.mp4");
        File.Delete(temp);
        // The stills are 000000.jpg .. in order (TimelapsePlan.FramePath). Two minutes plus a second per still at most.
        var budget = TimeSpan.FromMinutes(2) + TimeSpan.FromSeconds(frames.Count);
        Gst.Run(CameraPipelines.Render(dir, frames.Count, plan.Fps, temp), budget, ct);
        if (!File.Exists(temp) || new FileInfo(temp).Length == 0) throw new TimelapseException("The video could not be encoded");
        File.Move(temp, output, overwrite: false); // never replaces a file (the service picked a free name)
    }, ct);

    /// <summary>Camera failures in plain words for the widget.</summary>
    public static string CameraError(Exception ex) => ex switch
    {
        UnauthorizedAccessException => "The system did not allow the camera. Allow it in Settings > Privacy > Camera.",
        TimelapseException => ex.Message,
        _ => $"The camera could not be opened: {ex.Message}",
    };
}
