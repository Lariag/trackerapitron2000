using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace TrackerApi;

/// <summary>The keys file, written by hand: one line per <c>key permission project name</c>. The key and the project
/// have no spaces; the permission is one letter, <c>W</c> (read and write) or <c>R</c> (read only), in either case; the
/// name is the rest of the line. A line starting with <c>#</c> is a comment. A request is let in only when its key,
/// project and user match one line, and a write only when that line has <c>W</c>. A key may be shared by several
/// names, always of one project: a key never opens two projects, so a key and a user name one project and a request
/// may leave the project out. Read once, and again whenever the file's modification time or size changes, so an
/// edit (a key changed, a line added) applies to the next request without a restart.</summary>
public sealed partial class KeyRing(string path, ILogger<KeyRing> logger)
{
    private sealed record Entry(byte[] Key, bool CanWrite, string Project, string Name);

    /// <summary>Who a request is: the user's name as the keys file spells it, the key's project, and whether the
    /// key's line lets it write.</summary>
    public sealed record Access(string Name, string Project, bool CanWrite);

    private readonly Lock _lock = new();
    private List<Entry> _entries = [];
    private (DateTime, long)? _stamp;

    /// <summary>A project name: what a folder of the data can be called, so no path can be made from one.</summary>
    [GeneratedRegex("^[A-Za-z0-9_-]+$")]
    public static partial Regex ProjectName();

    /// <summary>The access of a key for this user (names compared ignoring case, as the tracker does) on
    /// <paramref name="project"/> (any, when null); null when no line matches.</summary>
    public Access? Authenticate(string? key, string? project, string user)
    {
        if (string.IsNullOrEmpty(key))
            return null;
        var given = Encoding.UTF8.GetBytes(key);
        Access? found = null;
        foreach (var entry in Current())
        {
            // Every line of this user is compared in fixed time: how long it takes says nothing of the key.
            if ((project is null || entry.Project == project)
                && string.Equals(entry.Name, user, StringComparison.OrdinalIgnoreCase)
                && CryptographicOperations.FixedTimeEquals(entry.Key, given))
                found = new Access(entry.Name, entry.Project, entry.CanWrite);
        }
        return found;
    }

    // The entries, read again when the file changed since the last read; none while the file is missing.
    private List<Entry> Current()
    {
        lock (_lock)
        {
            var info = new FileInfo(path);
            (DateTime, long)? stamp = info.Exists ? (info.LastWriteTimeUtc, info.Length) : null;
            if (stamp != _stamp)
            {
                _entries = stamp is null ? [] : Parse(File.ReadAllLines(path));
                _stamp = stamp;
                logger.LogInformation("keys file read: {Count} entries", _entries.Count);
            }
            return _entries;
        }
    }

    // Parse the lines: blank ones and comments ignored; a malformed line (missing fields, no W or R permission, a
    // project that is not a plain name) or a key already used for another project is skipped and logged, by line
    // number only: never its key.
    private List<Entry> Parse(string[] lines)
    {
        var entries = new List<Entry>();
        // The project of each key: a key may be shared by several names, always of one project.
        var keys = new Dictionary<string, string>(StringComparer.Ordinal);
        for (var i = 0; i < lines.Length; i++)
        {
            var line = lines[i].Trim();
            // Only whole lines are comments, as a name may hold a #.
            if (line.Length == 0 || line.StartsWith('#'))
                continue;
            var fields = line.Split(' ', 4, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            var permission = fields.Length > 1 ? fields[1].ToUpperInvariant() : "";
            if (fields.Length < 4 || permission is not ("W" or "R"))
            {
                logger.LogWarning("keys file line {Line} skipped: expected 'key W|R project name'", i + 1);
                continue;
            }
            var (key, project, name) = (fields[0], fields[2], fields[3]);
            if (!ProjectName().IsMatch(project))
            {
                logger.LogWarning("keys file line {Line} skipped: a project is letters, digits, - and _", i + 1);
                continue;
            }
            if (keys.TryGetValue(key, out var known) && known != project)
            {
                logger.LogWarning("keys file line {Line} skipped: its key is already used for another project", i + 1);
                continue;
            }
            keys[key] = project;
            entries.Add(new Entry(Encoding.UTF8.GetBytes(key), permission == "W", project, name));
        }
        return entries;
    }
}
