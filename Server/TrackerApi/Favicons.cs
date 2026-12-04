using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text.Json;

namespace TrackerApi;

/// <summary>Each project's own icon: the web GUI's ring (Misc/favicon.py) drawn from the project's items, one slice per
/// type sized by its items, its closed share (done and dropped) darker. Kept in the data's cache folder, never in the
/// project's tracker. Made on the first request for it, and again after a command that adds or removes items, at most
/// once every <see cref="TrackerSettings.FaviconMinutes"/>; a change in between waits for the next such command.</summary>
public sealed class Favicons(TrackerSettings settings, TrackRunner runner, ILogger<Favicons> logger)
{
    /// <summary>The item types, in the icon's order (clockwise from the top), as the tracker names them.</summary>
    private static readonly string[] Types = ["spec", "feature", "bug", "debt", "problem"];

    /// <summary>The commands after which a project's icon may be out of date: they add or remove items.</summary>
    public static readonly string[] ChangingCommands = ["add", "delete", "restore"];

    // The regenerations running, one per project at most.
    private readonly ConcurrentDictionary<string, Task> _running = new();

    private string PathOf(string project) => Path.Combine(settings.CacheDir, project, "favicon.svg");

    /// <summary>The project's icon as SVG, made now when it has none yet; null when it cannot be made (no items, or the
    /// generator failed): the caller then serves the default icon.</summary>
    public async Task<string?> Get(string project, string user)
    {
        var path = PathOf(project);
        if (!File.Exists(path))
            await Regenerate(project, user);
        return File.Exists(path) ? await File.ReadAllTextAsync(path) : null;
    }

    /// <summary>A command that adds or removes items ran on the project: the icon is made again, in the background, when
    /// it is older than the least time between two regenerations (or missing).</summary>
    public void Changed(string project, string user)
    {
        var info = new FileInfo(PathOf(project));
        if (!info.Exists || DateTime.UtcNow - info.LastWriteTimeUtc >= TimeSpan.FromMinutes(settings.FaviconMinutes))
            _ = Regenerate(project, user);
    }

    // Make the project's icon; a regeneration already running for it is waited for instead of starting another.
    private Task Regenerate(string project, string user)
    {
        var task = _running.GetOrAdd(project, _ => Task.Run(async () =>
        {
            try
            {
                await Build(project, user);
            }
            catch (Exception error)
            {
                logger.LogWarning("the icon of {Project} could not be made: {Error}", project, error.Message);
            }
            finally
            {
                _running.TryRemove(project, out Task? _);
            }
        }));
        return task;
    }

    // The project's counts by type from its report, then the generator run on them into a temporary file, swapped in.
    private async Task Build(string project, string user)
    {
        var report = await runner.Locked(project, token => runner.Run(project, user, ["report"], null, token),
                                         () => TrackResult.Refused("timed out"));
        if (report.ExitCode != 0)
            throw new InvalidOperationException(report.Stderr.Trim());
        var byType = JsonDocument.Parse(report.Stdout).RootElement.GetProperty("items").GetProperty("by_type");
        var weights = new List<int>();
        var closed = new List<int>();
        foreach (var type in Types)
        {
            var found = byType.TryGetProperty(type, out var counts);
            weights.Add(found ? counts.GetProperty("total").GetInt32() : 0);
            closed.Add(found ? Status(counts, "done") + Status(counts, "dropped") : 0);
        }
        if (weights.Sum() == 0)
            return;  // no items: the default icon stands for the project
        var folder = Path.GetDirectoryName(PathOf(project))!;
        Directory.CreateDirectory(folder);
        var temp = Directory.CreateTempSubdirectory("trackerapi-icon-");
        try
        {
            await RunGenerator(["--svg-only", "--colors", string.Join(",", Types), "--weights", string.Join(",", weights),
                                "--closed", string.Join(",", closed), "--style", TrackerSettings.StyleSheet,
                                "--out", temp.FullName]);
            File.Move(Path.Combine(temp.FullName, "favicon.svg"), PathOf(project), overwrite: true);
            logger.LogInformation("icon of {Project} made", project);
        }
        finally
        {
            temp.Delete(recursive: true);
        }
    }

    private static int Status(JsonElement counts, string status) =>
        counts.TryGetProperty("by_status", out var statuses) && statuses.TryGetProperty(status, out var n) ? n.GetInt32() : 0;

    // Run Misc/favicon.py with these arguments, within the request time limit; an error when it fails.
    private async Task RunGenerator(IEnumerable<string> args)
    {
        var start = new ProcessStartInfo(settings.Python)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
        };
        start.ArgumentList.Add(TrackerSettings.FaviconScript);
        foreach (var arg in args)
            start.ArgumentList.Add(arg);
        using var process = Process.Start(start) ?? throw new InvalidOperationException("the icon generator did not start");
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(settings.TimeoutSeconds));
        var stderr = process.StandardError.ReadToEndAsync(CancellationToken.None);
        _ = process.StandardOutput.ReadToEndAsync(CancellationToken.None);
        try
        {
            await process.WaitForExitAsync(limit.Token);
        }
        catch (OperationCanceledException)
        {
            process.Kill(entireProcessTree: true);
            throw new InvalidOperationException("the icon generator timed out");
        }
        if (process.ExitCode != 0)
            throw new InvalidOperationException((await stderr).Trim());
    }
}
