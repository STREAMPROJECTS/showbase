// The answers of a made-up site for RoundReports.cs (tests/outbox.test.ts).
using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Showbase;

static class RoundReportsCheck
{
    static readonly Dictionary<string, object> results = new Dictionary<string, object>();

    static void Run(string name, int players, Func<string, int, int> answer, bool closing = false)
    {
        int posts = 0, waits = 0;
        var list = new List<object>();
        for (int i = 0; i < players; i++)
            list.Add(new Dictionary<string, object> { { "ticket", "t-" + i }, { "won", i == 0 } });
        list.Add(new Dictionary<string, object> { { "organizer", true }, { "won", false } });
        var round = new Dictionary<string, object> { { "room", "ABCD1234" }, { "device", "d" }, { "gameId", "g" }, { "round", "r" }, { "seconds", 60 }, { "players", list } };
        var outcome = RoundReports.Send(round, delegate(string path, object value)
        {
            int status = answer(path, posts++);
            if (status == 0)
                throw new HttpRequestException("lost");
            var body = path == "/api/play-ticket" ? "{\"ticket\":\"00000000-0000-4000-8000-000000000001\"}" : "{}";
            return Task.FromResult(new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(body) });
        }, delegate { return closing; }, delegate(int ms) { waits++; return Task.FromResult(0); }).Result;
        results[name] = new Dictionary<string, object>
        {
            { "refused", outcome.Refused }, { "unsent", outcome.Unsent }, { "signedOut", outcome.SignedOut },
            { "final", outcome.Final }, { "posts", posts }, { "waits", waits }
        };
    }

    static string Left(RoundReports.Outcome outcome)
    {
        var rounds = new Queue<Dictionary<string, object>>();
        foreach (var device in new[] { "d", "d", "e" })
            rounds.Enqueue(new Dictionary<string, object> { { "device", device } });
        RoundReports.Leave(rounds, new Dictionary<string, object> { { "device", "d" } }, outcome);
        var left = new List<string>();
        foreach (var round in rounds)
            left.Add((string)round["device"]);
        return String.Join(" ", left);
    }

    static void Main()
    {
        results["leave"] = new Dictionary<string, object>
        {
            { "counted", Left(new RoundReports.Outcome()) },
            { "signedOut", Left(new RoundReports.Outcome { Unsent = 1, SignedOut = true }) },
            { "busy", Left(new RoundReports.Outcome { Unsent = 1 }) }
        };
        Run("counted", 161, delegate { return 200; });
        // The organizer's ticket is issued, the results themselves are refused.
        Run("refused", 161, delegate(string path, int n) { return path == "/api/play-ticket" ? 200 : 400; });
        Run("mismatch", 161, delegate(string path, int n) { return path == "/api/play-ticket" ? 200 : 409; });
        Run("signedOut", 161, delegate { return 401; });
        Run("otherAccount", 161, delegate(string path, int n) { return path == "/api/play-ticket" ? 200 : 403; });
        Run("busy", 161, delegate(string path, int n) { return 503; });
        Run("lostOnce", 161, delegate(string path, int n) { return n == 1 ? 0 : 200; });
        Run("noOwnTicket", 161, delegate(string path, int n) { return path == "/api/play-ticket" ? 503 : 200; });
        Run("onlyOrganizer", 0, delegate { return 401; });
        Run("closing", 161, delegate { return 200; }, true);
        Console.WriteLine(new JavaScriptSerializer().Serialize(results));
    }
}
