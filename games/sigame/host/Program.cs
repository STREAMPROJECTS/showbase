// One Showbase lobby of the original SIGame («Своя игра»). The Host's Node room starts this process,
// writes one JSON command per line to stdin and reads one JSON event per line from stdout:
//   in:  start {folder, media, mediaDir, name, language, showman, players, computers, rules, time}
//        join {peer, name, role: Player|Showman|Viewer, male, limit, seat, back}   send {peer, text}   leave {peer}   stop
//   out: ready, joined {peer, result, role}, receive {peer, text, system, sender}, persons {persons},
//        stage {stage, name, current, total}, report {results, completed, seconds, package}, kick {name},
//        error {message}
// The engine (games/sigame/engine) is unchanged; this file is the Showbase side of the bridge, written
// after the SignalR room of github.com/ReyRom/SIGame.SelfHost (MIT).
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Showbase.SIGame;

Console.InputEncoding = new UTF8Encoding(false);
var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" };
var events = new Events(output);
var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
Room? room = null;

try
{
    while (await input.ReadLineAsync() is { } line)
    {
        if (line.Length == 0) continue;
        JsonObject command;
        try { command = JsonNode.Parse(line)?.AsObject() ?? throw new JsonException(); }
        catch (Exception) { events.Error("Команда не разобрана"); continue; }
        var op = (string?)command["op"];
        try
        {
            switch (op)
            {
                case "start":
                    if (room is not null) { events.Error("Игра уже создана"); break; }
                    room = Room.Create(command, events);
                    events.Emit(new JsonObject { ["op"] = "ready" });
                    break;
                case "join":
                    if (room is null) { events.Joined((string?)command["peer"] ?? "", "GameNotFound"); break; }
                    await room.JoinAsync(command);
                    break;
                case "send":
                    if (room is not null) await room.SendAsync(command);
                    break;
                case "leave":
                    if (room is not null) await room.LeaveAsync((string?)command["peer"] ?? "");
                    break;
                case "stop":
                    if (room is not null) await room.DisposeAsync();
                    return 0;
                default:
                    events.Error("Неизвестная команда");
                    break;
            }
        }
        catch (Exception error) when (error is not OutOfMemoryException)
        {
            events.Error(error is InvalidDataException ? error.Message : "Ошибка игры");
            Console.Error.WriteLine(error);
        }
    }
}
finally
{
    if (room is not null) await room.DisposeAsync();
}
return 0;

namespace Showbase.SIGame
{
    /// <summary>Writes one event per line; engine threads write through the same lock.</summary>
    public sealed class Events(StreamWriter output)
    {
        private static readonly JsonSerializerOptions Options = new()
        {
            Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        };
        private readonly Lock gate = new();

        public void Emit(JsonObject body)
        {
            var text = body.ToJsonString(Options);
            lock (gate) output.WriteLine(text);
        }

        public void Error(string message) => Emit(new JsonObject { ["op"] = "error", ["message"] = message });

        public void Joined(string peer, string result, SIData.GameRole? role = null) =>
            Emit(new JsonObject { ["op"] = "joined", ["peer"] = peer, ["result"] = result, ["role"] = role?.ToString() });
    }

    public static class Json
    {
        public static readonly JsonSerializerOptions Settings = new()
        {
            PropertyNameCaseInsensitive = true,
            Converters = { new JsonStringEnumConverter() },
        };
    }
}
