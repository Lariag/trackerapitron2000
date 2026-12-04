namespace TrackerApi;

/// <summary>A settings file written by hand (the keys, the backups), read again whenever its modification time or size
/// changes, so an edit applies at once without a restart. Its lines are handed to a parser that skips blank lines and
/// comments (a line starting with <c>#</c>, whole lines only) for it; while the file is missing, the parser gets none.</summary>
public sealed class WatchedFile<T>(string path, Func<IReadOnlyList<(int Number, string Line)>, T> parse)
{
    private readonly Lock _lock = new();
    private T? _value;
    private (DateTime, long)? _stamp;
    private bool _read;

    /// <summary>The parsed file, read again when it changed since the last read.</summary>
    public T Current()
    {
        lock (_lock)
        {
            var info = new FileInfo(path);
            (DateTime, long)? stamp = info.Exists ? (info.LastWriteTimeUtc, info.Length) : null;
            if (!_read || stamp != _stamp)
            {
                var lines = stamp is null ? [] : File.ReadAllLines(path)
                    .Select((line, i) => (Number: i + 1, Line: line.Trim()))
                    .Where(entry => entry.Line.Length > 0 && !entry.Line.StartsWith('#'))
                    .ToList();
                _value = parse(lines);
                _stamp = stamp;
                _read = true;
            }
            return _value!;
        }
    }
}
