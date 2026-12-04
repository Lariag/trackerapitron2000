namespace TrackerApi;

/// <summary>The server's configuration (section "Tracker"): where the data and the tracker's code are, which
/// Python runs it, and how long a request may take. Set by environment variables in the container
/// (<c>Tracker__DataDir</c>...) or on the command line (<c>--Tracker:DataDir=...</c>).</summary>
public sealed class TrackerSettings
{
    /// <summary>The data folder: <c>keys.txt</c> and <c>projects/&lt;project&gt;/</c>, each a tracker folder.</summary>
    public string DataDir { get; set; } = "";

    /// <summary>The tracker repository's folder (trackertron2000): it runs its <c>Tracker/track.py</c>.</summary>
    public string TrackerDir { get; set; } = "";

    /// <summary>The Python executable that runs the tracker.</summary>
    public string Python { get; set; } = "python3";

    /// <summary>The longest a request may take, waiting for its project included; then its command is killed.</summary>
    public int TimeoutSeconds { get; set; } = 30;

    /// <summary>How often the backups are looked at (a backup due, old ones to remove), in seconds.</summary>
    public double BackupCheckSeconds { get; set; } = 60;

    /// <summary>The least time between two regenerations of a project's icon, in minutes.</summary>
    public double FaviconMinutes { get; set; } = 10;

    public string KeysFile => Path.Combine(DataDir, "keys.txt");
    public string ProjectsDir => Path.Combine(DataDir, "projects");
    /// <summary>The backup plans (written by hand) and where the backups go, one folder per project.</summary>
    public string BackupsFile => Path.Combine(DataDir, "backups.txt");
    public string BackupsDir => Path.Combine(DataDir, "backups");
    public string TrackScript => Path.Combine(TrackerDir, "Tracker", "track.py");
    /// <summary>Where each project's icon is kept: generated, never part of a project's tracker.</summary>
    public string CacheDir => Path.Combine(DataDir, "cache");
    /// <summary>The icon generator and the style sheet it reads the colours from, both published with the server.</summary>
    public static string FaviconScript => Path.Combine(AppContext.BaseDirectory, "Misc", "favicon.py");
    public static string StyleSheet => Path.Combine(AppContext.BaseDirectory, "wwwroot", "style.css");

    // Refuse to start with a configuration that cannot work, saying which setting is wrong.
    public void Validate()
    {
        if (string.IsNullOrWhiteSpace(DataDir) || !Directory.Exists(DataDir))
            throw new InvalidOperationException($"Tracker:DataDir is not a folder: '{DataDir}'");
        if (!File.Exists(TrackScript))
            throw new InvalidOperationException($"Tracker:TrackerDir has no Tracker/track.py: '{TrackerDir}'");
        if (TimeoutSeconds <= 0)
            throw new InvalidOperationException("Tracker:TimeoutSeconds must be positive");
    }
}
