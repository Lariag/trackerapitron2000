namespace TrackerApi;

/// <summary>A tracker command line as a client sent it, read the way the CLI reads it: the global options before
/// the command name (<c>--user</c>, <c>--dir</c>, <c>--json</c>), the command, and its own arguments. The CLI takes
/// no shortened options, so only the full names count. The user is taken out (the server passes the one it
/// authenticated), <c>--dir</c> dropped (the server uses the project's own folder), and every file argument must be
/// <c>-</c> (stdin) or a file the client sent (<c>:N</c>, the N-th of the request's files): never a server path.</summary>
public sealed class CommandLine
{
    /// <summary>The options that name a file to read, and the <c>set</c> assignment that does (<c>body=@PATH</c>).</summary>
    public static readonly string[] FileOptions = ["--file", "--body-file", "--set-file", "--old-file", "--new-file"];

    /// <summary>The tracker commands that only read. Any other command writes (an unknown one too: a read-only key is
    /// refused rather than let through a command this list does not know); `section` reads unless it sets.</summary>
    private static readonly string[] ReadCommands =
        ["guide", "next", "list", "refs", "show", "history", "sections", "section", "questions", "subjects", "users",
         "report", "export", "download", "whoami", "favicon"];
    private const string BodyFromFile = "body=@";

    public string? User { get; private set; }
    public string? Command { get; private set; }
    /// <summary>The global options kept (all but --user and --dir), in order.</summary>
    public List<string> Globals { get; } = [];
    /// <summary>The command's own arguments, file references still as the client sent them.</summary>
    public List<string> Rest { get; } = [];
    /// <summary>Why the server refuses this command line; null when it does not.</summary>
    public string? Error { get; private set; }

    /// <summary>Whether this command line changes the tracker: what a read-only key may not run.</summary>
    public bool Writes => Command is null || !ReadCommands.Contains(Command)
                          || (Command == "section" && Rest.Any(arg => arg is "--set" or "--set-file"
                                                                       || arg.StartsWith("--set=") || arg.StartsWith("--set-file=")));

    public static CommandLine Parse(IReadOnlyList<string> args)
    {
        var line = new CommandLine();
        var users = 0;
        var i = 0;
        for (; i < args.Count && args[i].StartsWith('-') && args[i] != "-"; i++)
        {
            var arg = args[i];
            if (arg == "--user" || arg.StartsWith("--user="))
            {
                users++;
                line.User = arg == "--user" ? (i + 1 < args.Count ? args[++i] : null) : arg["--user=".Length..];
            }
            else if (arg == "--dir")
                i++;  // and its value: the server's own folder is used
            else if (!arg.StartsWith("--dir="))
                line.Globals.Add(arg);
        }
        if (i < args.Count)
        {
            line.Command = args[i];
            line.Rest.AddRange(args.Skip(i + 1));
        }
        line.User = line.User?.Trim();
        if (users > 1)
            line.Error = "only one --user";
        else if (string.IsNullOrEmpty(line.User))
            line.Error = "a remote command needs --user NAME";
        return line;
    }

    /// <summary>The command's arguments with each file reference made a path: <c>:N</c> becomes <c>paths[N]</c> and
    /// <c>-</c> stays stdin. Anything else in a file argument, or an N out of range, sets <see cref="Error"/> and
    /// returns null.</summary>
    public List<string>? ResolveFiles(IReadOnlyList<string> paths)
    {
        var resolved = new List<string>(Rest.Count);
        for (var i = 0; i < Rest.Count; i++)
        {
            var arg = Rest[i];
            if (FileOptions.Contains(arg) && i + 1 < Rest.Count)
            {
                resolved.Add(arg);
                arg = Resolve(Rest[++i], paths);
            }
            else if (FileOptions.FirstOrDefault(o => arg.StartsWith(o + "=")) is { } option)
                arg = option + "=" + Resolve(arg[(option.Length + 1)..], paths);
            else if (Command == "set" && arg.StartsWith(BodyFromFile))
                arg = BodyFromFile + Resolve(arg[BodyFromFile.Length..], paths);
            if (Error is not null)
                return null;
            resolved.Add(arg);
        }
        return resolved;
    }

    // One file argument's value: stdin as it is, a sent file as its path; a path of the server's own refused.
    private string Resolve(string value, IReadOnlyList<string> paths)
    {
        if (value == "-")
            return value;
        if (value.StartsWith(':') && int.TryParse(value[1..], out var n) && n >= 0 && n < paths.Count)
            return paths[n];
        Error = $"a file argument must be '-' or a file the client sent, not a path on the server: {value}";
        return value;
    }
}
