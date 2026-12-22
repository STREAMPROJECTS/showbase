using System.Text.Json;
using System.Text.Json.Nodes;
using SI.Contracts;
using SI.Contracts.Models;
using SICore;
using SICore.Clients;
using SICore.Contracts;
using SICore.Models;
using SICore.Network;
using SICore.Network.Clients;
using SICore.Network.Configuration;
using SICore.Network.Servers;
using SICore.Results;
using SIData;
using TimeSettings = SI.Contracts.TimeSettings;
using Account = SI.Contracts.Models.Account;
using SIPackages;
using SIPackages.Containers;
using SIPackages.Core;

namespace Showbase.SIGame;

/// <summary>One SICore game and the people the Showbase room has seated in it.</summary>
public sealed class Room : IAsyncDisposable
{
    /// <summary>Media of the pack are named by this address; the Node room maps it to its own copy.</summary>
    public const string MediaBase = "https://sbm.invalid/";

    // What a person may send to the game. Engine-internal messages (CONNECT, DISCONNECT and the like)
    // are refused: identity comes from the room, never from the text (list after SIGame.SelfHost).
    private static readonly HashSet<string> Commands = new(StringComparer.Ordinal)
    {
        "ANSWER", "ANSWER_VERSION", "APELLATE", "ATOM", "AVATAR", "BAN", "CHANGE", "CHOICE", "CONFIG",
        "DELETE", "I", "INFO", "ISRIGHT", "LEADERBOARD", "MARK", "MEDIALOADED", "MEDIA_PRELOAD_PROGRESS",
        "MOVE", "MOVEABLE", "PASS", "PAUSE", "PIN", "READY", "REPORT", "SEAT", "SELECT_PLAYER", "SETCHOOSER",
        "SETHOST", "SETJOINMODE", "SET_OPTIONS", "SET_STAKE", "START", "TOGGLE", "UNBAN", "VALIDATE",
    };

    private readonly PrimaryNode node = new(new NodeConfiguration());
    private readonly SIDocument document;
    private readonly Game game;
    private readonly Events events;
    private readonly SemaphoreSlim gate = new(1);
    private readonly Dictionary<string, Client> peers = new();
    private readonly DateTimeOffset started = DateTimeOffset.UtcNow;
    // Who runs the table now: the engine takes table changes only from this person.
    private volatile string host;
    // Until the game begins, a player who comes after «Начать игру» still gets a place of their own.
    private volatile bool begun;
    private bool disposed;

    // The engine's own computer players: the table's «Сделать ботом» picks from these, as in SIGame, and a
    // rehearsal seats them at once. One for every seat a table can have.
    private static readonly string[] ComputerNames =
    [
        "Бот Ася", "Бот Боря", "Бот Вика", "Бот Гоша", "Бот Даша", "Бот Егор",
        "Бот Жанна", "Бот Захар", "Бот Ира", "Бот Костя", "Бот Лена", "Бот Миша",
    ];

    private static SIData.ComputerAccount[] Computers(string[] names) => names.Select((name, i) =>
    {
        var account = new SIData.ComputerAccount(name, i % 2 == 1);
        account.Randomize();
        return account;
    }).ToArray();

    private Room(SIDocument document, RoomSettings room, TimeSettings time, RulesSettings rules, string language,
        Events events)
    {
        this.document = document;
        this.events = events;
        host = room.HostName ?? "";
        node.Error += (error, warning) => Console.Error.WriteLine(error);
        game = GameRunner.CreateGame(node, room, time, rules, language, document, new EngineHost(this),
            new NoShare(), Computers(ComputerNames), Computers(["Бот-ведущий"]), [], new NoAvatars(), new NoPin(), null, room.Name);
        game.PersonsChanged += (_, _, _) => Persons();
        game.Controller.StageChanged += (_, stage, name, current, total) =>
        {
            begun |= stage is not GameStages.Created;
            events.Emit(new JsonObject
            {
                ["op"] = "stage", ["stage"] = stage.ToString(), ["name"] = name, ["current"] = current, ["total"] = total,
            });
        };
        // Run outside the engine lock: leaving takes the same lock.
        game.DisconnectRequested += (sender, name) =>
            _ = Task.Run(() => events.Emit(new JsonObject { ["op"] = "kick", ["name"] = name }));
        game.Run();
        Persons();
    }

    public static Room Create(JsonObject command, Events events)
    {
        var folder = (string?)command["folder"] ?? throw new InvalidDataException("Не выбран пак");
        var mediaDir = (string?)command["mediaDir"] ?? throw new InvalidDataException("Не выбран пак");
        var media = command["media"]?.Deserialize<Dictionary<string, string>>() ?? new();
        var name = Clip((string?)command["name"], 60, "Своя игра");
        var showman = Name((string?)command["showman"]) ?? throw new InvalidDataException("Нет имени ведущего");
        var seats = Math.Clamp((int?)command["players"] ?? 3, 1, 12);
        var computers = Math.Clamp((int?)command["computers"] ?? 0, 0, seats);
        var language = (string?)command["language"] == "en-US" ? "en-US" : "ru-RU";
        var rules = command["rules"]?.Deserialize<RulesSettings>(Json.Settings) ?? new RulesSettings();
        // Preloading sends every remote person the media of the whole round, answers included.
        rules.PreloadRoundContent = false;
        var time = command["time"]?.Deserialize<TimeSettings>(Json.Settings) ?? new TimeSettings();
        var room = new RoomSettings
        {
            Name = name,
            HostName = showman,
            Showman = new Account { Name = showman, Type = AccountType.Human },
            Players = Enumerable.Range(0, seats).Select(i => i < seats - computers
                ? new Account { Name = "", Type = AccountType.Human }
                : new Account { Name = ComputerNames[i - (seats - computers)], Type = AccountType.Bot }).ToArray(),
            IsPrivate = true,
        };
        var document = Open(folder, media, mediaDir);
        try { return new Room(document, room, time, rules, language, events); }
        catch { document.Dispose(); throw; }
    }

    private static SIDocument Open(string folder, Dictionary<string, string> media, string mediaDir)
    {
        if (!File.Exists(Path.Combine(folder, "content.xml"))) throw new InvalidDataException("Пак не найден");
        try
        {
            var document = SIDocument.Load(new Store(folder, media, mediaDir));
            if (document.Package.Rounds.Count == 0) { document.Dispose(); throw new InvalidDataException("В паке нет раундов"); }
            return document;
        }
        catch (InvalidDataException) { throw; }
        catch (Exception error) { Console.Error.WriteLine(error); throw new InvalidDataException("Пак не читается"); }
    }

    public async Task JoinAsync(JsonObject command)
    {
        var peer = (string?)command["peer"] ?? "";
        var name = Name((string?)command["name"]);
        if (peer.Length == 0 || name is null) { events.Joined(peer, "InvalidUserName"); return; }
        if (!Enum.TryParse<GameRole>((string?)command["role"], out var role) || !Enum.IsDefined(role))
        {
            events.Joined(peer, "InvalidRole");
            return;
        }
        await gate.WaitAsync();
        try
        {
            if (disposed) { events.Joined(peer, "GameNotFound"); return; }
            if (peers.TryGetValue(peer, out var existing))
            {
                events.Joined(peer, existing.Name == name ? "Ok" : "NameIsOccupied");
                return;
            }
            if (node.Contains(name)) { events.Joined(peer, "NameIsOccupied"); return; }
            // «seat» is the place to sit at and «back» says it was theirs: the score belongs to the place, so a
            // player who was away sits down exactly where they sat. Who is coming back joins beside the table
            // first — the engine itself would put them on the first free place.
            var seat = role == GameRole.Player && (int?)command["seat"] is { } wanted && IsFree(wanted) ? wanted : -1;
            var back = seat >= 0 && (bool?)command["back"] == true;
            var client = new Client(name);
            client.MessageReceived += message =>
            {
                if (message.IsSystem && message.Text.StartsWith("HOSTNAME\n", StringComparison.Ordinal))
                    host = message.Text.Split('\n')[1];
                events.Emit(new JsonObject
                {
                    ["op"] = "receive", ["peer"] = peer, ["text"] = message.Text, ["system"] = message.IsSystem,
                    ["sender"] = message.Sender,
                });
                return ValueTask.CompletedTask;
            };
            client.ConnectTo(node);
            // «limit» is how many places the organizer allows: the table was laid for those who had come by the start.
            var places = game.GetInfo().Where(p => p.Role == GameRole.Player).ToArray();
            if (role == GameRole.Player && !begun && places.Length < ((int?)command["limit"] ?? 0) &&
                !places.Any(p => !p.IsOnline && string.IsNullOrWhiteSpace(p.Name)))
                await game.OnMessageReceivedAsync(new Message("CONFIG\nADDTABLE", host, NetworkConstants.GameName));
            var result = await game.AuthenticateAsync(name, (bool?)command["male"] ?? true, back ? GameRole.Viewer : role, null);
            if (result != AuthenticationResult.Ok)
            {
                node.DeleteClient(name);
                events.Joined(peer, result.ToString());
                return;
            }
            peers.Add(peer, client);
            if (seat >= 0 && SeatOf(name) != seat && IsFree(seat))
                await game.OnMessageReceivedAsync(new Message($"CONFIG\nSET\nplayer\n{seat}\n{name}", host,
                    NetworkConstants.GameName));
            events.Joined(peer, "Ok", role == GameRole.Showman ? role : SeatOf(name) >= 0 ? GameRole.Player : GameRole.Viewer);
        }
        finally { gate.Release(); }
    }

    private int SeatOf(string name) =>
        Array.FindIndex(game.GetInfo().Where(p => p.Role == GameRole.Player).ToArray(), p => p.Name == name);

    private bool IsFree(int seat) =>
        game.GetInfo().Where(p => p.Role == GameRole.Player).ElementAtOrDefault(seat) is { IsOnline: false, Name: Constants.FreePlace };

    public async Task SendAsync(JsonObject command)
    {
        var peer = (string?)command["peer"] ?? "";
        var text = (string?)command["text"];
        if (text is null || text.Length == 0 || text.Length > 16384) return;
        await gate.WaitAsync();
        try
        {
            if (disposed || !peers.TryGetValue(peer, out var client)) return;
            if (!Commands.Contains(text.Split('\n')[0])) { events.Error("Команда не поддерживается"); return; }
            client.SendMessage(text, true, NetworkConstants.GameName);
        }
        finally { gate.Release(); }
    }

    public async Task LeaveAsync(string peer)
    {
        await gate.WaitAsync();
        try
        {
            if (disposed || !peers.Remove(peer, out var client)) return;
            node.DeleteClient(client.Name);
            await game.OnMessageReceivedAsync(new Message($"DISCONNECT\n{client.Name}\n+", NetworkConstants.GameName,
                NetworkConstants.GameName));
        }
        finally { gate.Release(); }
    }

    private void Persons()
    {
        var persons = new JsonArray();
        foreach (var p in game.GetInfo())
            persons.Add(new JsonObject { ["name"] = p.Name, ["role"] = p.Role.ToString(), ["online"] = p.IsOnline });
        events.Emit(new JsonObject { ["op"] = "persons", ["persons"] = persons });
    }

    internal void Report(GameResult result)
    {
        var results = new JsonObject();
        foreach (var (name, score) in result.Results) results[name] = score;
        events.Emit(new JsonObject
        {
            ["op"] = "report", ["results"] = results, ["completed"] = result.Completed,
            ["seconds"] = (int)Math.Min(14400, (DateTimeOffset.UtcNow - started).TotalSeconds),
            ["package"] = result.PackageName ?? "",
        });
    }

    public async ValueTask DisposeAsync()
    {
        await gate.WaitAsync();
        try
        {
            if (disposed) return;
            disposed = true;
            peers.Clear();
            await node.DisposeAsync();
        }
        finally
        {
            document.Dispose();
            gate.Release();
        }
    }

    /// <summary>A person's name for the engine: 1–40 printable characters, none of the engine's addresses.</summary>
    private static string? Name(string? value)
    {
        var name = (value ?? "").Trim();
        if (name.Length == 0 || name.Length > 40 || name.Any(char.IsControl) || name is "@" or "*" ||
            name.StartsWith('_') || name == Constants.FreePlace) return null;
        return name;
    }

    private static string Clip(string? value, int max, string fallback)
    {
        var text = (value ?? "").Trim();
        return text.Length == 0 ? fallback : text.Length > max ? text[..max] : text;
    }

    private sealed class EngineHost(Room room) : IGameHost
    {
        public HostOptions Options { get; } = new();
        public int MaxImageSizeKb => 10240;
        public int MaxAudioSizeKb => 51200;
        public int MaxVideoSizeKb => 102400;
        public bool AreCustomAvatarsSupported => false;
        public void SendError(Exception exc, bool isWarning = false) => Console.Error.WriteLine(exc);
        public void SaveReport(GameResult result) => room.Report(result);
        public string? GetAd(string localization, out int adId) { adId = 0; return null; }
        public void LogWarning(string message) => Console.Error.WriteLine(message);
    }

    /// <summary>Package media are named by <see cref="MediaBase"/>; nothing else is shared.</summary>
    private sealed class NoShare : IFileShare
    {
        public string CreateResourceUri(ResourceKind resourceKind, Uri relativePath) =>
            resourceKind == ResourceKind.Package ? MediaBase + relativePath.OriginalString : "";
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    private sealed class NoAvatars : IAvatarHelper
    {
        public bool FileExists(string fileName) => false;
        public (ErrorCode, string)? ExtractAvatarData(string base64data, string fileName) => null;
        public void AddFile(string sourceFilePath, string fileName) =>
            throw new NotSupportedException("Аватарки берутся из профиля Showbase");
    }

    private sealed class NoPin : IPinHelper
    {
        public int? Pin => null;
        public int GeneratePin() => 0;
    }

    /// <summary>
    /// A pack the Host has unpacked: content.xml and Texts/ in its folder, media files named by sha256 in
    /// the media store. Every media file is addressed as <see cref="MediaBase"/> + sha256.
    /// </summary>
    private sealed class Store : ISIPackageContainer
    {
        private readonly string folder;
        private readonly string mediaDir;
        private readonly Dictionary<string, string> exact = new(StringComparer.Ordinal);
        private readonly Dictionary<string, string> loose = new(StringComparer.OrdinalIgnoreCase);

        public Store(string folder, Dictionary<string, string> media, string mediaDir)
        {
            this.folder = Path.GetFullPath(folder);
            this.mediaDir = Path.GetFullPath(mediaDir);
            foreach (var (key, sha) in media)
            {
                if (sha.Length != 64 || !sha.All(Uri.IsHexDigit)) continue;
                exact[key] = sha;
                loose.TryAdd(key, sha);
                loose.TryAdd(Unescape(key), sha);
            }
        }

        private static string Unescape(string value)
        {
            try { return Uri.UnescapeDataString(value); } catch (UriFormatException) { return value; }
        }

        private string? Sha(string category, string name)
        {
            var key = category + "/" + name;
            return exact.GetValueOrDefault(key) ?? loose.GetValueOrDefault(key) ?? loose.GetValueOrDefault(Unescape(key));
        }

        private string? Text(string name)
        {
            if (name != "content.xml" && !name.StartsWith("Texts/", StringComparison.Ordinal)) return null;
            var path = Path.GetFullPath(Path.Combine(folder, name));
            return path.StartsWith(folder + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) && File.Exists(path)
                ? path : null;
        }

        public MediaInfo? TryGetMedia(string category, string name)
        {
            var sha = Sha(category, name);
            if (sha is null) return null;
            var file = new FileInfo(Path.Combine(mediaDir, sha));
            if (!file.Exists) return null;
            return new MediaInfo(() => file.OpenRead(), file.Length, new Uri(MediaBase + sha));
        }

        public IEnumerable<string> GetEntries(string category) =>
            exact.Keys.Where(k => k.StartsWith(category + "/", StringComparison.Ordinal)).Select(k => k[(category.Length + 1)..]);

        public long GetStreamLength(string name) => Text(name) is { } path ? new FileInfo(path).Length : -1;

        public long GetStreamLength(string category, string name)
        {
            if (category == "Texts") return GetStreamLength("Texts/" + name);
            var sha = Sha(category, name);
            var file = sha is null ? null : new FileInfo(Path.Combine(mediaDir, sha));
            return file is { Exists: true } ? file.Length : -1;
        }

        public StreamInfo? GetStream(string name, bool read = true)
        {
            if (Text(name) is not { } path) return null;
            var stream = File.OpenRead(path);
            return new StreamInfo(stream, stream.Length);
        }

        public StreamInfo? GetStream(string category, string name, bool read = true)
        {
            if (category == "Texts") return GetStream("Texts/" + name, read);
            var sha = Sha(category, name);
            var file = sha is null ? null : new FileInfo(Path.Combine(mediaDir, sha));
            if (file is not { Exists: true }) return null;
            var stream = file.OpenRead();
            return new StreamInfo(stream, stream.Length);
        }

        public void CreateStream(string name) => throw new NotSupportedException();
        public void CreateStream(string category, string name) => throw new NotSupportedException();
        public Task CreateStreamAsync(string category, string name, Stream stream, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
        public bool DeleteStream(string name) => false;
        public bool DeleteStream(string category, string name) => false;
        public ISIPackageContainer CopyTo(Stream stream, bool close, out bool isNew) => throw new NotSupportedException();
        public void Flush() { }
        public void Dispose() { }
    }
}
