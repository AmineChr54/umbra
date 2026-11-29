namespace Umbra.Linux.Tests;

/// <summary>The GStreamer pipelines of the Linux timelapse (#363): host-built paths only, quoted for gst_parse_launch.</summary>
public sealed class CameraPipelinesTests
{
    [Theory]
    [InlineData("/home/me/x.jpg", "\"/home/me/x.jpg\"")]
    [InlineData("/home/a b/x.jpg", "\"/home/a b/x.jpg\"")]
    [InlineData("/home/q\"uote/x", "\"/home/q\\\"uote/x\"")]
    [InlineData("/home/back\\slash", "\"/home/back\\\\slash\"")]
    [InlineData("/home/a ! fakesink/x", "\"/home/a ! fakesink/x\"")] // inside quotes, not a new element
    public void Values_are_quoted_so_a_path_cannot_add_elements(string value, string quoted) =>
        Assert.Equal(quoted, CameraPipelines.Quote(value));

    [Theory]
    [InlineData("/home/a\nb")]
    [InlineData("/home/a\0b")]
    public void Control_characters_are_refused(string value) =>
        Assert.Throws<ArgumentException>(() => CameraPipelines.Quote(value));

    [Fact]
    public void A_still_takes_the_last_of_the_warm_up_frames_from_each_source()
    {
        var portal = CameraPipelines.Still(new CameraSource.Portal(17), "/d/000003.jpg");
        Assert.StartsWith("pipewiresrc fd=17 num-buffers=30 ", portal);
        Assert.EndsWith("! videoconvert ! jpegenc quality=90 ! multifilesink location=\"/d/000003.jpg\"", portal);
        Assert.StartsWith("v4l2src device=\"/dev/video0\" num-buffers=30", CameraPipelines.Still(new CameraSource.Device("/dev/video0"), "/d/x.jpg"));
        Assert.StartsWith("videotestsrc ", CameraPipelines.Still(new CameraSource.TestPattern(), "/d/x.jpg"));
        Assert.Throws<ArgumentException>(() => CameraPipelines.Still(new CameraSource.Portal(-1), "/d/x.jpg"));
    }

    [Fact]
    public void The_render_reads_exactly_the_stills_at_the_plan_fps_into_a_720p_h264_mp4()
    {
        var p = CameraPipelines.Render("/data/timelapse/pomodoro", 42, 30, "/data/timelapse/pomodoro/render.mp4");
        Assert.StartsWith("multifilesrc location=\"/data/timelapse/pomodoro/%06d.jpg\" index=0 stop-index=41 caps=\"image/jpeg,framerate=(fraction)30/1\"", p);
        Assert.Contains("video/x-raw,width=1280,height=720,pixel-aspect-ratio=1/1,format=I420", p);
        Assert.Contains("x264enc", p);
        Assert.EndsWith("! mp4mux ! filesink location=\"/data/timelapse/pomodoro/render.mp4\"", p);
        Assert.DoesNotContain("souphttp", p); // no network element anywhere
        Assert.Throws<ArgumentOutOfRangeException>(() => CameraPipelines.Render("/d", 0, 30, "/d/r.mp4"));
    }

    [Fact]
    public void A_percent_in_the_stills_folder_is_not_a_printf_conversion() =>
        Assert.Contains("location=\"/home/100%%/t/%06d.jpg\"", CameraPipelines.Render("/home/100%/t", 1, 30, "/home/100%/t/r.mp4"));

    [Fact]
    public void The_first_v4l2_device_is_the_lowest_numbered()
    {
        Assert.Equal("/dev/video0", CameraPipelines.FirstDevice(["video2", "video0", "video10", "vcs"]));
        Assert.Equal("/dev/video2", CameraPipelines.FirstDevice(["video10", "video2"]));
        Assert.Null(CameraPipelines.FirstDevice(["videox", "tty0"]));
        Assert.Null(CameraPipelines.FirstDevice([]));
    }

    [Fact]
    public void An_encoder_or_muxer_missing_means_no_camera_support()
    {
        Assert.Contains("x264enc", CameraPipelines.Required);
        Assert.Contains("mp4mux", CameraPipelines.Required);
    }
}
