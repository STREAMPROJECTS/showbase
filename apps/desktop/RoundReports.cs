using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Showbase
{
    // Reports a finished round to the players' Showbase profiles. Players are identified by tickets their own
    // signed-in pages issued; the Host never holds a player's session. The round itself waits on the disk
    // (outbox.mjs) until the outcome here is final, so a batch that did not get through is sent again later.
    static class RoundReports
    {
        public sealed class Outcome
        {
            // Players the site refused for good, and players it has not answered for yet.
            public int Refused, Unsent;
            public bool SignedOut;
            public bool Final { get { return Unsent == 0; } }
        }
        // What still goes now after a round that could not. Another account's lobby, or one whose registration is gone,
        // holds back only its own rounds; a site that does not answer holds back all of them. They wait on the disk.
        public static void Leave(Queue<Dictionary<string, object>> rounds, Dictionary<string, object> round, Outcome outcome)
        {
            if (outcome.Final)
                return;
            var rest = rounds.ToArray();
            rounds.Clear();
            if (outcome.SignedOut)
                foreach (var next in rest)
                    if (!Object.Equals(next["device"], round["device"]))
                        rounds.Enqueue(next);
        }
        enum Answer { Counted, Refused, Later, SignedOut }

        public const int Batch = 80;
        // A slow site (a request times out after 8 s) or a dropped connection is tried again for about two minutes.
        static readonly int[] waits = { 2, 4, 8, 30, 60 };

        public static async Task<Outcome> Send(Dictionary<string, object> round, Func<string, object, Task<HttpResponseMessage>> post,
            Func<bool> stopped, Func<int, Task> wait)
        {
            var outcome = new Outcome();
            var players = new List<object>();
            Dictionary<string, object> own = null;
            foreach (var entry in (System.Collections.IEnumerable)round["players"])
            {
                var player = entry as Dictionary<string, object>;
                if (player == null || players.Count >= 1000)
                    continue;
                if (player.ContainsKey("organizer") && Object.Equals(player["organizer"], true))
                    own = player;
                else
                    players.Add(player);
            }
            for (int i = 0; i < players.Count; i += Batch)
                await Report(round, players.GetRange(i, Math.Min(Batch, players.Count - i)), outcome, post, stopped, wait);
            // The organizer's own seat is counted with a ticket this signed-in client asks for itself.
            if (own == null)
                return outcome;
            // The site does not answer: the whole round is sent again later, and what it has counted counts once.
            if (!outcome.Final)
            {
                outcome.Unsent++;
                return outcome;
            }
            string ticket = "";
            var answer = await Ask("/api/play-ticket", new Dictionary<string, object> { { "room", round["room"] } }, post, stopped, wait, delegate(string text)
            {
                var body = new JavaScriptSerializer().DeserializeObject(text) as Dictionary<string, object>;
                object value;
                if (body != null && body.TryGetValue("ticket", out value) && Regex.IsMatch(value as string ?? "", @"\A[0-9a-f-]{36}\z"))
                    ticket = (string)value;
            });
            if (ticket.Length == 0)
            {
                if (answer == Answer.Refused)
                    outcome.Refused++;
                else
                    outcome.Unsent++;
                outcome.SignedOut |= answer == Answer.SignedOut;
                return outcome;
            }
            var counted = new Dictionary<string, object> { { "ticket", ticket } };
            foreach (var key in new[] { "won", "rank", "seconds" })
                if (own.ContainsKey(key))
                    counted[key] = own[key];
            await Report(round, new List<object> { counted }, outcome, post, stopped, wait);
            return outcome;
        }

        static async Task Report(Dictionary<string, object> round, List<object> players, Outcome outcome,
            Func<string, object, Task<HttpResponseMessage>> post, Func<bool> stopped, Func<int, Task> wait)
        {
            if (!outcome.Final)
            {
                outcome.Unsent += players.Count;
                return;
            }
            var answer = await Ask("/api/results", new Dictionary<string, object>
            {
                { "room", round["room"] }, { "device", round["device"] }, { "gameId", round["gameId"] },
                { "round", round["round"] }, { "seconds", round["seconds"] }, { "players", players }
            }, post, stopped, wait, null);
            if (answer == Answer.Refused)
                outcome.Refused += players.Count;
            else if (answer != Answer.Counted)
                outcome.Unsent += players.Count;
            outcome.SignedOut |= answer == Answer.SignedOut;
        }

        static async Task<Answer> Ask(string path, object value, Func<string, object, Task<HttpResponseMessage>> post,
            Func<bool> stopped, Func<int, Task> wait, Action<string> read)
        {
            for (int attempt = 0; !stopped(); attempt++)
            {
                try
                {
                    using (var response = await post(path, value))
                    {
                        int status = (int)response.StatusCode;
                        if (response.IsSuccessStatusCode)
                        {
                            if (read != null)
                                read(await response.Content.ReadAsStringAsync());
                            return Answer.Counted;
                        }
                        // Nobody is signed in, or another account is: the round waits for its own organizer.
                        if (status == 401 || status == 403)
                            return Answer.SignedOut;
                        if (status < 500 && status != 408 && status != 429)
                            return Answer.Refused;
                    }
                }
                catch (Exception)
                {
                    // A lost connection, a timeout or an answer cut in half.
                }
                if (attempt >= waits.Length)
                    break;
                await wait(waits[attempt] * 1000);
            }
            return Answer.Later;
        }
    }
}
