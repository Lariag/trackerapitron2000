using System.Diagnostics;
using System.IO.Compression;

namespace TrackerApi;

/// <summary>What a client sends: the project (optional: a key and a user name one), the tracker command line as it
/// was typed (<c>--user</c> in it), the
/// standard input when the command reads it, and the text of each file it names (<c>:N</c> in the command line).
/// The key travels apart, in the <c>Authorization: Bearer</c> header.</summary>
public sealed record TrackRequest(string? Project, List<string>? Args, string? Stdin, List<string>? Files);

/// <summary>The three things a client can ask (run a command, download the database, export it) and the checks every
/// one goes through first: a user in the command line, and a key that opens this project for this user.</summary>
public sealed class Requests(TrackerSettings settings, KeyRing keys, TrackRunner runner, Favicons favicons,
                             ILogger<Requests> logger)
{
    private const string NotAllowed = "not allowed";
    private const string ReadOnly = "not allowed: this key can only read";

    /// <summary>A request let in: its command line, project and user, and whether its key may write (a key that may
    /// not only reads: it is refused every write, and taking the whole project out, the database or its export).</summary>
    private sealed record Admission(CommandLine Line, string Project, string User, bool CanWrite);

    /// <summary>Run a tracker command on the project and give back what it printed and its exit code.</summary>
    public async Task<IResult> Track(TrackRequest request, string? key)
    {
        var clock = Stopwatch.StartNew();
        var (admission, refusal) = Admit(request, key);
        if (admission is null)
            return Log(request, null, refusal!, clock);
        var line = admission.Line;
        if (line.Writes && !admission.CanWrite)
            return Log(request, admission, Refuse(403, ReadOnly), clock);
        if (line.Command == "export")
            return Log(request, admission, Refuse(400, "export runs through the client, which brings its files back"), clock);
        var result = await runner.Locked(admission.Project, async token =>
        {
            if (!Directory.Exists(runner.ProjectDir(admission.Project)) && line.Command != "init")
                return TrackResult.Refused("project not initialized: run init");
            var temp = Directory.CreateTempSubdirectory("trackerapi-");
            try
            {
                // Each file the client sent becomes a file of this request's own, named by its position.
                var files = request.Files ?? [];
                var paths = files.Select((_, n) => Path.Combine(temp.FullName, $"{n}.txt")).ToList();
                for (var n = 0; n < files.Count; n++)
                    await File.WriteAllTextAsync(paths[n], files[n], token);
                var rest = line.ResolveFiles(paths);
                if (rest is null)
                    return TrackResult.Refused(line.Error!);
                return await runner.Run(admission.Project, admission.User, [.. line.Globals, line.Command!, .. rest],
                                        request.Stdin, token);
            }
            finally
            {
                temp.Delete(recursive: true);
            }
        }, TimedOut);
        // Items added or removed: the project's icon may be out of date (made again at most every few minutes).
        if (result.ExitCode == 0 && Favicons.ChangingCommands.Contains(line.Command))
            favicons.Changed(admission.Project, admission.User);
        return Log(request, admission, Reply(result), clock, result.ExitCode);
    }

    /// <summary>The project's own icon (SVG), asked with the key like any request so it never shows in an address; the
    /// default icon when the project has none (no items yet, or it could not be made).</summary>
    public async Task<IResult> Favicon(TrackRequest request, string? key)
    {
        var clock = Stopwatch.StartNew();
        var (admission, refusal) = Admit(request, key);
        if (admission is null)
            return Log(request, null, refusal!, clock);
        var svg = Directory.Exists(runner.ProjectDir(admission.Project)) ? await favicons.Get(admission.Project, admission.User) : null;
        svg ??= await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "wwwroot", "favicon.svg"));
        return Log(request, admission, Results.Content(svg, "image/svg+xml"), clock, 0);
    }

    /// <summary>The project's database file, copied while no command runs on it; only for a key that writes.</summary>
    public async Task<IResult> Download(TrackRequest request, string? key)
    {
        var clock = Stopwatch.StartNew();
        var (admission, refusal) = Admit(request, key);
        if (admission is null)
            return Log(request, null, refusal!, clock);
        if (!admission.CanWrite)
            return Log(request, admission, Refuse(403, ReadOnly), clock);
        var database = Path.Combine(runner.ProjectDir(admission.Project), "tracker.db");
        var bytes = await runner.Locked<byte[]?>(admission.Project,
            async token => File.Exists(database) ? await File.ReadAllBytesAsync(database, token) : null, () => null);
        if (bytes is null)
            return Log(request, admission, Refuse(400, "project not initialized, or the server was too busy: try again"), clock);
        return Log(request, admission, Results.File(bytes, "application/octet-stream", "tracker.db"), clock, 0);
    }

    /// <summary>The project exported by the CLI (its markdown folder), as a zip holding that folder; only for a key
    /// that writes.</summary>
    public async Task<IResult> Export(TrackRequest request, string? key)
    {
        var clock = Stopwatch.StartNew();
        var (admission, refusal) = Admit(request, key);
        if (admission is null)
            return Log(request, null, refusal!, clock);
        if (!admission.CanWrite)
            return Log(request, admission, Refuse(403, ReadOnly), clock);
        var (result, zip) = await runner.Locked(admission.Project, async token =>
        {
            if (!Directory.Exists(runner.ProjectDir(admission.Project)))
                return (TrackResult.Refused("project not initialized: run init"), (byte[]?)null);
            var temp = Directory.CreateTempSubdirectory("trackerapi-export-");
            try
            {
                var run = await runner.Run(admission.Project, admission.User, ["export", temp.FullName], null, token);
                if (run.ExitCode != 0)
                    return (run, null);
                using var memory = new MemoryStream();
                await ZipFile.CreateFromDirectoryAsync(temp.FullName, memory, CompressionLevel.Optimal, false, token);
                return (run, memory.ToArray());
            }
            finally
            {
                temp.Delete(recursive: true);
            }
        }, () => (TimedOut(), null));
        var reply = zip is null ? Reply(result) : Results.File(zip, "application/zip", "export.zip");
        return Log(request, admission, reply, clock, result.ExitCode);
    }

    /// <summary>Who the key and the user are: the user's name as the keys file spells it, the key's project, and whether
    /// it may write (a read-only key: the web GUI shows itself read-only).</summary>
    public IResult WhoAmI(TrackRequest request, string? key)
    {
        var clock = Stopwatch.StartNew();
        var (admission, refusal) = Admit(request, key);
        if (admission is null)
            return Log(request, null, refusal!, clock);
        return Log(request, admission, Results.Json(new { user = admission.User, project = admission.Project, write = admission.CanWrite }), clock, 0);
    }

    // Who may run this: a user named once in the command line, and a key that is that user's, for the project asked
    // (or, when none is, the key's own project).
    private (Admission?, IResult?) Admit(TrackRequest request, string? key)
    {
        var line = CommandLine.Parse(request.Args ?? []);
        if (line.Error is not null)
            return (null, Refuse(400, line.Error));
        var project = string.IsNullOrEmpty(request.Project) ? null : request.Project;
        var found = project is null || KeyRing.ProjectName().IsMatch(project) ? keys.Authenticate(key, project, line.User!) : null;
        if (found is not { } user)
            return (null, Refuse(401, NotAllowed));
        return (new Admission(line, user.Project, user.Name, user.CanWrite), null);
    }

    private TrackResult TimedOut() => TrackResult.Refused($"timed out after {settings.TimeoutSeconds} s");

    private static IResult Reply(TrackResult result) =>
        Results.Json(new { exit_code = result.ExitCode, stdout = result.Stdout, stderr = result.Stderr });

    private static IResult Refuse(int status, string reason) =>
        Results.Json(new { exit_code = 1, stdout = "", stderr = $"track: {reason}\n" }, statusCode: status);

    // One line per request: who, which project, which command, how it ended and how long it took. Never a key, a
    // text or a file: only the command's name.
    private IResult Log(TrackRequest request, Admission? admission, IResult reply, Stopwatch clock, int? exitCode = null)
    {
        var command = admission?.Line.Command ?? CommandLine.Parse(request.Args ?? []).Command;
        logger.LogInformation("{User} {Project} {Command}: {Outcome} in {Ms} ms", admission?.User ?? "(refused)",
                              admission?.Project ?? request.Project, command, exitCode is { } code ? $"exit {code}" : "refused",
                              clock.ElapsedMilliseconds);
        return reply;
    }
}
