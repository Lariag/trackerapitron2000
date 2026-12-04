using System.Globalization;
using System.IO.Compression;

namespace TrackerApi;

/// <summary>One project's backup plan, a line of the backups file: a backup at most every <see cref="EveryHours"/> (and
/// only when the project changed since its last one), at most <see cref="Keep"/> kept, none older than
/// <see cref="Days"/>. The kept backups aim at ages growing by a constant ratio, from the interval to the oldest age, so
/// some old ones survive however many are kept.</summary>
public sealed record BackupPlan(string Project, double EveryHours, int Keep, double Days)
{
    /// <summary>The ages the kept backups aim at, in hours, youngest first: every × ratio^i, the last one the oldest age.</summary>
    public double[] TargetAges()
    {
        var oldest = Days * 24;
        var ratio = Math.Pow(oldest / EveryHours, 1.0 / (Keep - 1));
        return Enumerable.Range(0, Keep).Select(i => EveryHours * Math.Pow(ratio, i)).ToArray();
    }

    /// <summary>The backups to keep among those taken at these times, at this moment: none older than the oldest age;
    /// the newest always; then, in each band between two target ages, the oldest one. At most <see cref="Keep"/>.</summary>
    public HashSet<DateTime> ToKeep(IEnumerable<DateTime> taken, DateTime now)
    {
        var targets = TargetAges();
        var alive = taken.Where(time => (now - time).TotalHours <= Days * 24).OrderBy(time => time).ToList();
        var kept = new HashSet<DateTime>();
        if (alive.Count == 0)
            return kept;
        kept.Add(alive[^1]);
        for (var band = 0; band < targets.Length; band++)
        {
            var from = band == 0 ? 0 : targets[band - 1];
            var to = targets[band];
            // The oldest backup whose age falls in this band.
            var oldest = alive.Where(time => (now - time).TotalHours > from && (now - time).TotalHours <= to)
                              .Cast<DateTime?>().FirstOrDefault();
            if (oldest is { } time)
                kept.Add(time);
        }
        // The newest and one per band can exceed the count by one: the youngest band's yields to the newest.
        while (kept.Count > Keep)
            kept.Remove(kept.Where(time => time != alive[^1]).Max());
        return kept;
    }
}

/// <summary>The backups: the plans of the backups file (one line per project: <c>project every keep days</c>, with
/// <c>#</c> comments; a project without a line has no backups) and the work of taking and thinning them, run by
/// <see cref="BackupScheduler"/>. A backup is the project's database, copied while no command runs on it, gzip-compressed,
/// in <c>DATA_DIR/backups/&lt;project&gt;/tracker_&lt;UTC date&gt;_&lt;time&gt;Z.db.gz</c>. Backups are only ever read from
/// the server's folder; restoring is by hand (README). A removed line leaves its project's backups as they are.</summary>
public sealed class Backups(TrackerSettings settings, TrackRunner runner, ILogger<Backups> logger)
{
    private const string Prefix = "tracker_";
    private const string Suffix = "Z.db.gz";
    private const string TimeFormat = "yyyyMMdd_HHmmss";

    private readonly WatchedFile<List<BackupPlan>> _file = new(settings.BackupsFile, lines => Parse(lines, logger));

    /// <summary>The plans of the backups file as it is now.</summary>
    public List<BackupPlan> Plans() => _file.Current();

    private string FolderOf(string project) => Path.Combine(settings.BackupsDir, project);

    /// <summary>The project's backups by the time they were taken (from their names).</summary>
    public Dictionary<DateTime, string> Taken(string project)
    {
        var found = new Dictionary<DateTime, string>();
        var folder = FolderOf(project);
        if (!Directory.Exists(folder))
            return found;
        foreach (var path in Directory.GetFiles(folder, Prefix + "*" + Suffix))
        {
            var stamp = Path.GetFileName(path)[Prefix.Length..^Suffix.Length];
            if (DateTime.TryParseExact(stamp, TimeFormat, CultureInfo.InvariantCulture,
                                       DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var time))
                found[time] = path;
        }
        return found;
    }

    /// <summary>One pass over a plan at this moment: a backup when one is due and the project changed since its last one,
    /// then the backups thinned to those the plan keeps.</summary>
    public async Task Run(BackupPlan plan, DateTime now)
    {
        var database = Path.Combine(runner.ProjectDir(plan.Project), "tracker.db");
        if (!File.Exists(database))
            return;
        var taken = Taken(plan.Project);
        var last = taken.Count > 0 ? taken.Keys.Max() : (DateTime?)null;
        var due = last is null || (now - last.Value).TotalHours >= plan.EveryHours;
        var changed = last is null || File.GetLastWriteTimeUtc(database) > last.Value;
        if (due && changed)
            await Take(plan.Project, database, now);
        Thin(plan, now);
    }

    // The database copied while no command runs on the project (never half written), then compressed into a temporary
    // file swapped in under its final name.
    private async Task Take(string project, string database, DateTime now)
    {
        var bytes = await runner.Locked<byte[]?>(project, token => File.ReadAllBytesAsync(database, token)!, () => null);
        if (bytes is null)
        {
            logger.LogWarning("backup of {Project} postponed: the project was busy", project);
            return;
        }
        var folder = FolderOf(project);
        Directory.CreateDirectory(folder);
        var path = Path.Combine(folder, Prefix + now.ToString(TimeFormat, CultureInfo.InvariantCulture) + Suffix);
        var temp = path + ".tmp";
        await using (var file = File.Create(temp))
        await using (var gzip = new GZipStream(file, CompressionLevel.Optimal))
            await gzip.WriteAsync(bytes);
        File.Move(temp, path, overwrite: true);
        logger.LogInformation("backup of {Project}: {File} ({Size} KB)", project, Path.GetFileName(path),
                              new FileInfo(path).Length / 1024);
    }

    // Delete the backups the plan does not keep.
    private void Thin(BackupPlan plan, DateTime now)
    {
        var taken = Taken(plan.Project);
        var kept = plan.ToKeep(taken.Keys, now);
        foreach (var (time, path) in taken.Where(entry => !kept.Contains(entry.Key)))
        {
            File.Delete(path);
            logger.LogInformation("backup of {Project} removed: {File}", plan.Project, Path.GetFileName(path));
        }
    }

    // The plans, one per valid line: `project every keep days` (every in hours, days for the oldest age; decimals
    // allowed). A malformed line, or one for a project already given, is skipped and logged; each plan's target ages
    // are logged, so a line's meaning can be seen.
    private static List<BackupPlan> Parse(IReadOnlyList<(int Number, string Line)> lines, ILogger logger)
    {
        var plans = new List<BackupPlan>();
        foreach (var (number, line) in lines)
        {
            var fields = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            var valid = fields.Length == 4 && KeyRing.ProjectName().IsMatch(fields[0])
                        && double.TryParse(fields[1], NumberStyles.Float, CultureInfo.InvariantCulture, out var every)
                        && int.TryParse(fields[2], out var keep)
                        && double.TryParse(fields[3], NumberStyles.Float, CultureInfo.InvariantCulture, out var days)
                        && every > 0 && keep >= 2 && days * 24 > every;
            if (!valid)
            {
                logger.LogWarning("backups file line {Line} skipped: expected 'project every keep days' (every in hours, "
                                  + "keep at least 2, days longer than every)", number);
                continue;
            }
            if (plans.Any(plan => plan.Project == fields[0]))
            {
                logger.LogWarning("backups file line {Line} skipped: {Project} already has a line", number, fields[0]);
                continue;
            }
            var plan = new BackupPlan(fields[0], double.Parse(fields[1], CultureInfo.InvariantCulture),
                                      int.Parse(fields[2]), double.Parse(fields[3], CultureInfo.InvariantCulture));
            plans.Add(plan);
            logger.LogInformation("backups of {Project}: every {Every} h, kept at ages {Ages}", plan.Project, plan.EveryHours,
                                  string.Join(", ", plan.TargetAges().Select(Age)));
        }
        logger.LogInformation("backups file read: {Count} projects", plans.Count);
        return plans;
    }

    // An age in hours as read: minutes, hours or days.
    private static string Age(double hours) => hours < 1 ? $"{hours * 60:0.#} min" : hours < 48 ? $"{hours:0.#} h" : $"{hours / 24:0.#} d";
}

/// <summary>Runs the backups: a pass over every plan every <see cref="TrackerSettings.BackupCheckSeconds"/>, each
/// project on its own, an error in one never stopping the others.</summary>
public sealed class BackupScheduler(Backups backups, TrackerSettings settings, ILogger<BackupScheduler> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stopping)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(settings.BackupCheckSeconds));
        do
        {
            foreach (var plan in backups.Plans())
            {
                try
                {
                    await backups.Run(plan, DateTime.UtcNow);
                }
                catch (Exception error)
                {
                    logger.LogWarning("backup of {Project} failed: {Error}", plan.Project, error.Message);
                }
            }
        } while (await timer.WaitForNextTickAsync(stopping));
    }
}
