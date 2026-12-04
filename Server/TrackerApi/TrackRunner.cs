using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;

namespace TrackerApi;

/// <summary>What a run of the tracker CLI gave: its exit code and its two outputs, as the client prints them.</summary>
public sealed record TrackResult(int ExitCode, string Stdout, string Stderr)
{
    public static TrackResult Refused(string reason) => new(1, "", $"track: {reason}\n");
}

/// <summary>Runs the tracker CLI on a project's folder, one command at a time per project (two projects never wait
/// for each other): a write and the dump it rewrites never overlap another's. The wait and the run share the
/// request's time limit; a command still running then is killed.</summary>
public sealed class TrackRunner(TrackerSettings settings)
{
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _locks = new();
    private static readonly UTF8Encoding Utf8 = new(false);

    public string ProjectDir(string project) => Path.Combine(settings.ProjectsDir, project);

    /// <summary>Run <paramref name="action"/> holding the project's lock, within the time limit; a refusal when the
    /// limit passes first.</summary>
    public async Task<T> Locked<T>(string project, Func<CancellationToken, Task<T>> action, Func<T> timedOut)
    {
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(settings.TimeoutSeconds));
        var gate = _locks.GetOrAdd(project, _ => new SemaphoreSlim(1, 1));
        try
        {
            await gate.WaitAsync(limit.Token);
        }
        catch (OperationCanceledException)
        {
            return timedOut();
        }
        try
        {
            return await action(limit.Token);
        }
        catch (OperationCanceledException)
        {
            return timedOut();
        }
        finally
        {
            gate.Release();
        }
    }

    /// <summary>Run the CLI as <paramref name="user"/> on the project's folder with these arguments (global options,
    /// command and its arguments) and this standard input. Called holding the project's lock.</summary>
    public async Task<TrackResult> Run(string project, string user, IEnumerable<string> args, string? stdin,
                                       CancellationToken token)
    {
        var start = new ProcessStartInfo(settings.Python)
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardInputEncoding = Utf8,
            StandardOutputEncoding = Utf8,
            StandardErrorEncoding = Utf8,
            UseShellExecute = false,
        };
        // Only what the server decides reaches the CLI: never a user or a folder from the environment.
        start.Environment.Remove("TRACK_USER");
        start.Environment.Remove("TRACKER_DIR");
        start.ArgumentList.Add(settings.TrackScript);
        start.ArgumentList.Add("--dir");
        start.ArgumentList.Add(ProjectDir(project));
        start.ArgumentList.Add("--user");
        start.ArgumentList.Add(user);
        foreach (var arg in args)
            start.ArgumentList.Add(arg);

        using var process = Process.Start(start) ?? throw new InvalidOperationException("the tracker did not start");
        var stdout = process.StandardOutput.ReadToEndAsync(CancellationToken.None);
        var stderr = process.StandardError.ReadToEndAsync(CancellationToken.None);
        try
        {
            // A command that never reads its input may exit first: the pipe then breaks, and that is no error.
            try
            {
                if (stdin is not null)
                    await process.StandardInput.WriteAsync(stdin.AsMemory(), token);
                process.StandardInput.Close();
            }
            catch (IOException)
            {
            }
            await process.WaitForExitAsync(token);
        }
        catch (OperationCanceledException)
        {
            process.Kill(entireProcessTree: true);
            throw;
        }
        return new TrackResult(process.ExitCode, await stdout, await stderr);
    }
}
