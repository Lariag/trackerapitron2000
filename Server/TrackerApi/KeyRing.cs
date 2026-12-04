using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace TrackerApi;

/// <summary>The keys file, written by hand: one line per <c>key project name</c> (the key and the project have no
/// spaces; the name is the rest of the line; a line starting with <c>#</c> is a comment). A request is let in only when its key, project and user match one
/// line. A key may be shared by several names, always of one project: a key never opens two projects. Read once and read again whenever the file's modification time or size changes, so an edit (a key
/// changed, a line added) applies to the next request without a restart. Keys are unique, so a key and a user name
/// one project: a request may leave the project out.</summary>
public sealed partial class KeyRing(string path, ILogger<KeyRing> logger)
{
    private sealed record Entry(byte[] Key, string Project, string Name);

    private readonly Lock _lock = new();
    private List<Entry> _entries = [];
    private (DateTime, long)? _stamp;

    /// <summary>A project name: what a folder of the data can be called, so no path can be made from one.</summary>
    [GeneratedRegex("^[A-Za-z0-9_-]+$")]
    public static partial Regex ProjectName();

    /// <summary>The user's name as the keys file spells it and the key's project, when the key is this user's (names
    /// compared ignoring case, as the tracker does) and opens <paramref name="project"/> (any, when null); null
    /// otherwise.</summary>
    public (string Name, string Project)? Authenticate(string? key, string? project, string user)
    {
        if (string.IsNullOrEmpty(key))
            return null;
        var given = Encoding.UTF8.GetBytes(key);
        (string, string)? found = null;
        foreach (var entry in Current())
        {
            // Every line of this user is compared in fixed time: how long it takes says nothing of the key.
            if ((project is null || entry.Project == project)
                && string.Equals(entry.Name, user, StringComparison.OrdinalIgnoreCase)
                && CryptographicOperations.FixedTimeEquals(entry.Key, given))
                found = (entry.Name, entry.Project);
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

    // Parse the lines: blank ones ignored; a malformed line (missing fields, a project that is not a plain name)
    // or a key already used by an earlier line is skipped and logged (by line number, never its key).
    private List<Entry> Parse(string[] lines)
    {
        var entries = new List<Entry>();
        // The project of each key: a key may be shared by several names, always of one project.
        var keys = new Dictionary<string, string>(StringComparer.Ordinal);
        for (var i = 0; i < lines.Length; i++)
        {
            var line = lines[i].Trim();
            // Blank lines and comments (a line starting with #) are ignored; only whole lines, as a name may hold a #.
            if (line.Length == 0 || line.StartsWith('#'))
                continue;
            var fields = line.Split(' ', 3, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            if (fields.Length < 3 || !ProjectName().IsMatch(fields[1]))
            {
                logger.LogWarning("keys file line {Line} skipped: expected 'key project name'", i + 1);
                continue;
            }
            if (keys.TryGetValue(fields[0], out var project) && project != fields[1])
            {
                logger.LogWarning("keys file line {Line} skipped: its key is already used for another project", i + 1);
                continue;
            }
            keys[fields[0]] = fields[1];
            entries.Add(new Entry(Encoding.UTF8.GetBytes(fields[0]), fields[1], fields[2]));
        }
        return entries;
    }
}
