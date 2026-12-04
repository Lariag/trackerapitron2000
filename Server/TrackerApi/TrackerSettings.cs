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

    public string KeysFile => Path.Combine(DataDir, "keys.txt");
    public string ProjectsDir => Path.Combine(DataDir, "projects");
    public string TrackScript => Path.Combine(TrackerDir, "Tracker", "track.py");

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
