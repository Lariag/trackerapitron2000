// The tracker's remote API: runs the tracker CLI (the server's own copy of trackertron2000's Tracker/track.py) for
// clients that authenticate with a key, each project in its own data folder, and serves the web GUI (Web/, published
// as wwwroot) at /. See README.md.
using Microsoft.AspNetCore.ResponseCompression;
using TrackerApi;

var builder = WebApplication.CreateBuilder(args);
var settings = builder.Configuration.GetSection("Tracker").Get<TrackerSettings>() ?? new TrackerSettings();
settings.Validate();
Directory.CreateDirectory(settings.ProjectsDir);
builder.Services.AddSingleton(settings);
builder.Services.AddSingleton(services => new KeyRing(settings.KeysFile, services.GetRequiredService<ILogger<KeyRing>>()));
builder.Services.AddSingleton<TrackRunner>();
builder.Services.AddSingleton<Favicons>();
builder.Services.AddSingleton<Backups>();
builder.Services.AddHostedService<BackupScheduler>();
builder.Services.AddSingleton<Requests>();
// Replies compressed: a list with every note's text is a few MB of JSON, a fraction of that compressed. The page and
// the API share one origin and the key is no cookie, so compressing over HTTPS gives nothing away.
builder.Services.AddResponseCompression(options =>
{
    options.EnableForHttps = true;
    options.Providers.Add<BrotliCompressionProvider>();
    options.Providers.Add<GzipCompressionProvider>();
});
// A request body holds whole texts and files: room for a long body, not for anything unbounded.
builder.WebHost.ConfigureKestrel(kestrel => kestrel.Limits.MaxRequestBodySize = 32 * 1024 * 1024);
var app = builder.Build();

app.UseResponseCompression();
// The page runs only its own scripts and styles and talks only to this server: a script slipped into an item's text
// (sanitized out anyway) could not run, nor send a key anywhere. Images may come from the web, as markdown allows.
app.Use(async (context, next) =>
{
    var headers = context.Response.Headers;
    headers.ContentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; "
                                    + "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
    headers.XContentTypeOptions = "nosniff";
    headers["Referrer-Policy"] = "no-referrer";
    await next();
});
app.UseDefaultFiles();
// The page always as published: an updated server is never shown through an old cached script.
app.UseStaticFiles(new StaticFileOptions { OnPrepareResponse = file => file.Context.Response.Headers.CacheControl = "no-cache" });

app.MapGet("/health", () => Results.Text("up"));
app.MapPost("/whoami", (TrackRequest request, HttpRequest http, Requests requests) => requests.WhoAmI(request, Bearer(http)));
app.MapPost("/track", (TrackRequest request, HttpRequest http, Requests requests) => requests.Track(request, Bearer(http)));
app.MapPost("/favicon", (TrackRequest request, HttpRequest http, Requests requests) => requests.Favicon(request, Bearer(http)));
app.MapPost("/download", (TrackRequest request, HttpRequest http, Requests requests) => requests.Download(request, Bearer(http)));
app.MapPost("/export", (TrackRequest request, HttpRequest http, Requests requests) => requests.Export(request, Bearer(http)));
app.Run();

// The key of a request: its `Authorization: Bearer KEY` header; null without one.
static string? Bearer(HttpRequest http)
{
    var header = http.Headers.Authorization.ToString();
    return header.StartsWith("Bearer ", StringComparison.Ordinal) ? header["Bearer ".Length..].Trim() : null;
}
