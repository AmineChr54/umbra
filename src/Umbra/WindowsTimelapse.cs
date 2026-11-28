using Windows.Media.Capture;
using Windows.Media.Editing;
using Windows.Media.MediaProperties;
using Windows.Media.Transcoding;
using Windows.Storage;

namespace Umbra;

/// <summary>
/// The Windows half of <see cref="TimelapseService"/> (Core): the webcam through Windows.Media.Capture, the MP4 render with
/// Windows' own encoder (no external program) and the wording of Windows' camera errors. No WebView is involved, so no
/// page ever gets the stream.
/// </summary>
static class WindowsTimelapse
{
    /// <summary>A failure of the camera, in words for the widget (the privacy switch, no camera, anything else).</summary>
    public static string CameraError(Exception ex) => ex switch
    {
        UnauthorizedAccessException => "Windows blocked the camera. Turn on Settings > Privacy & security > Camera > Let desktop apps access your camera.",
        _ when ex.HResult == unchecked((int)0xC00D36D5) => "No camera was found",
        _ => $"The camera could not be opened: {ex.Message}",
    };

    /// <summary>
    /// Stills to MP4 (H.264) with Windows' MediaComposition: each still is a clip of exactly one frame at the plan's fps
    /// (<see cref="TimelapsePlan.ClipDuration"/>), encoded at 720p and the plan's frame rate.
    /// </summary>
    public static async Task RenderMp4Async(IReadOnlyList<string> frames, TimelapsePlan plan, string output, CancellationToken ct)
    {
        var composition = new MediaComposition();
        for (var i = 0; i < frames.Count; i++)
        {
            ct.ThrowIfCancellationRequested();
            var still = await StorageFile.GetFileFromPathAsync(frames[i]).AsTask(ct).ConfigureAwait(false);
            composition.Clips.Add(await MediaClip.CreateFromImageFileAsync(still, plan.ClipDuration(i)).AsTask(ct).ConfigureAwait(false));
        }
        var profile = MediaEncodingProfile.CreateMp4(VideoEncodingQuality.HD720p);
        profile.Video.FrameRate.Numerator = (uint)plan.Fps;
        profile.Video.FrameRate.Denominator = 1;
        var folder = await StorageFolder.GetFolderFromPathAsync(Path.GetDirectoryName(output)!).AsTask(ct).ConfigureAwait(false);
        var file = await folder.CreateFileAsync(Path.GetFileName(output), CreationCollisionOption.FailIfExists).AsTask(ct).ConfigureAwait(false);
        var result = await composition.RenderToFileAsync(file, MediaTrimmingPreference.Precise, profile).AsTask(ct).ConfigureAwait(false);
        if (result != TranscodeFailureReason.None) throw new TimelapseException($"Windows could not encode the video ({result})");
    }

    /// <summary>The default webcam through Windows.Media.Capture (no WebView involved, so no page ever gets the stream).</summary>
    public sealed class Camera : ITimelapseCamera
    {
        /// <summary>Stills are taken at the largest photo size up to this width (720p): enough for a 720p video, small on disk.</summary>
        const uint MaxWidth = 1280;
        MediaCapture? _capture;
        /// <summary>Set by <see cref="MediaCapture.Failed"/>: the device was lost or stopped, so every later still would fail too.</summary>
        volatile string? _failed;

        public async Task OpenAsync(CancellationToken ct)
        {
            _capture = new MediaCapture();
            _capture.Failed += (_, e) => _failed = string.IsNullOrWhiteSpace(e.Message) ? $"0x{e.Code:X8}" : e.Message.Trim();
            await _capture.InitializeAsync(new MediaCaptureInitializationSettings
            {
                StreamingCaptureMode = StreamingCaptureMode.Video,
                MemoryPreference = MediaCaptureMemoryPreference.Cpu,
            }).AsTask(ct).ConfigureAwait(false);
            try
            {
                var best = _capture.VideoDeviceController.GetAvailableMediaStreamProperties(MediaStreamType.Photo)
                    .OfType<VideoEncodingProperties>()
                    .Where(p => p.Width <= MaxWidth)
                    .OrderByDescending(p => p.Width * p.Height)
                    .FirstOrDefault()
                    ?? _capture.VideoDeviceController.GetAvailableMediaStreamProperties(MediaStreamType.VideoPreview)
                    .OfType<VideoEncodingProperties>()
                    .Where(p => p.Width <= MaxWidth)
                    .OrderByDescending(p => p.Width * p.Height)
                    .FirstOrDefault();
                if (best is not null)
                    await _capture.VideoDeviceController.SetMediaStreamPropertiesAsync(MediaStreamType.Photo, best).AsTask(ct).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                Log.Write($"Timelapse: could not pick a 720p photo size, using the camera default: {ex.Message}");
            }
            await Task.Delay(1500, ct).ConfigureAwait(false); // let auto exposure and white balance settle before the first still
        }

        public async Task CaptureAsync(string jpegPath, CancellationToken ct)
        {
            if (_failed is { } why) throw new TimelapseException($"The camera failed: {why}"); // the service reopens it
            var folder = await StorageFolder.GetFolderFromPathAsync(Path.GetDirectoryName(jpegPath)!).AsTask(ct).ConfigureAwait(false);
            var file = await folder.CreateFileAsync(Path.GetFileName(jpegPath), CreationCollisionOption.ReplaceExisting).AsTask(ct).ConfigureAwait(false);
            await _capture!.CapturePhotoToStorageFileAsync(ImageEncodingProperties.CreateJpeg(), file).AsTask(ct).ConfigureAwait(false);
        }

        public void Dispose() => _capture?.Dispose();
    }
}
