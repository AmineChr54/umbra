namespace Umbra.Linux;

/// <summary>Where a still comes from: the camera portal's PipeWire remote, a V4L2 device (no portal, never in a Flatpak), or a test pattern.</summary>
abstract record CameraSource
{
    /// <summary>The PipeWire remote the camera portal opened (<c>OpenPipeWireRemote</c>); the host closes its copy after the still.</summary>
    public sealed record Portal(int Fd) : CameraSource;
    /// <summary>A V4L2 capture device ("/dev/video0") where the desktop has no camera portal.</summary>
    public sealed record Device(string Path) : CameraSource;
    /// <summary>GStreamer's moving test pattern: Debug builds only (UMBRA_TEST_CAMERA), for the headless camera test.</summary>
    public sealed record TestPattern : CameraSource;
}

/// <summary>
/// The GStreamer pipelines of the Linux timelapse (#363), as descriptions for <c>gst_parse_launch</c>. Pure, so they are
/// unit tested. Every path here is host-built (the stills folder under Umbra's data folder and a temporary file in it);
/// the user's output folder never appears in a pipeline: the render goes to a temporary file the host then moves there.
/// No element here touches the network.
/// </summary>
static class CameraPipelines
{
    /// <summary>
    /// Frames per still: the camera runs about a second and the last frame is kept (each frame overwrites the file), so
    /// exposure and white balance have settled, like the 1.5 s Windows waits after opening the camera.
    /// </summary>
    public const int WarmupFrames = 30;

    /// <summary>The video is 720p, letterboxed when the camera's aspect differs.</summary>
    public const int VideoWidth = 1280, VideoHeight = 720;

    /// <summary>One JPEG still from the source into <paramref name="jpegPath"/>.</summary>
    public static string Still(CameraSource source, string jpegPath) =>
        $"{Source(source)} ! videoconvert ! jpegenc quality=90 ! multifilesink location={Quote(jpegPath)}";

    static string Source(CameraSource source) => source switch
    {
        CameraSource.Portal p when p.Fd >= 0 => $"pipewiresrc fd={p.Fd} num-buffers={WarmupFrames} always-copy=true",
        CameraSource.Device d => $"v4l2src device={Quote(d.Path)} num-buffers={WarmupFrames}",
        CameraSource.TestPattern => $"videotestsrc pattern=ball is-live=true num-buffers={WarmupFrames} ! video/x-raw,width=640,height=480,framerate=30/1",
        _ => throw new ArgumentException("no camera source", nameof(source)),
    };

    /// <summary>
    /// The stills <c>000000.jpg</c> .. (<paramref name="count"/> of them, numbered like <c>TimelapsePlan.FramePath</c>) as an
    /// H.264 MP4 at <paramref name="fps"/>, each still exactly one frame, into <paramref name="outputPath"/>.
    /// </summary>
    public static string Render(string stillsDir, int count, int fps, string outputPath)
    {
        if (count <= 0) throw new ArgumentOutOfRangeException(nameof(count));
        if (fps <= 0) throw new ArgumentOutOfRangeException(nameof(fps));
        // multifilesrc formats its location with printf: a '%' of the folder itself must not become a conversion.
        var pattern = stillsDir.Replace("%", "%%").TrimEnd('/') + "/%06d.jpg"; // a Linux path, also when tested on Windows
        return $"multifilesrc location={Quote(pattern)} index=0 stop-index={count - 1} caps=\"image/jpeg,framerate=(fraction){fps}/1\"" +
               " ! jpegdec ! videoconvert ! videoscale add-borders=true" +
               $" ! video/x-raw,width={VideoWidth},height={VideoHeight},pixel-aspect-ratio=1/1,format=I420" +
               " ! x264enc tune=stillimage speed-preset=medium ! video/x-h264,profile=high ! mp4mux" +
               $" ! filesink location={Quote(outputPath)}";
    }

    /// <summary>The elements the timelapse needs besides a source: without one of them the camera is "not available".</summary>
    public static readonly string[] Required = ["videoconvert", "jpegenc", "multifilesink", "multifilesrc", "jpegdec", "videoscale", "x264enc", "mp4mux"];

    /// <summary>A double-quoted value for gst_parse_launch (backslash and quote escaped); refuses control characters.</summary>
    public static string Quote(string value)
    {
        if (value.Any(char.IsControl)) throw new ArgumentException("control character in a pipeline value", nameof(value));
        return "\"" + value.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"";
    }

    /// <summary>The first V4L2 capture device by number (/dev/video0, then 1...). Null without any.</summary>
    public static string? FirstDevice(IEnumerable<string> devNames) =>
        devNames.Select(n => (n, ok: n.StartsWith("video", StringComparison.Ordinal) && int.TryParse(n.AsSpan(5), out var i) ? i : -1))
            .Where(x => x.ok >= 0).OrderBy(x => x.ok).Select(x => "/dev/" + x.n).FirstOrDefault();
}
