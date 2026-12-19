// Separate networks on one Linux computer: every stand has an «internet», the organizer's home router and
// the player's networks, each in a network namespace of its own. Nothing leaves the computer. Needs root.
import { execFileSync } from "node:child_process";

const sh = (line) => execFileSync("sh", ["-ec", line], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
export const site = { name: "showbase.test", v4: "198.51.100.10", v6: "2001:db8:ffff::10" };

/**
 * What a router does with UDP:
 * - home: an ordinary home router. One public port per socket whoever it talks to; answers only from addresses
 *   the computer has already written to.
 * - open: the same, but anybody may write to that port (a game console setting, a forwarded port, UPnP).
 * - strict: mobile operators and offices. A new public port for every destination.
 * - blocked: no UDP but name lookups.
 */
function nat(ns, inside, kind) {
	const run = (rule) => `ip netns exec ${ns} iptables ${rule}`;
	return [
		run("-P FORWARD DROP"),
		run("-A INPUT -i wan -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT"),
		run("-A INPUT -i wan -j DROP"),
		run("-A FORWARD -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT"),
		...(kind === "blocked" ? [run("-A FORWARD -p udp ! --dport 53 -j DROP")] : []),
		run("-A FORWARD -i lan -o wan -j ACCEPT"),
		run(`-t nat -A POSTROUTING -o wan -j MASQUERADE${kind === "strict" ? " --random-fully" : ""}`),
		...(kind === "open"
			? [run(`-t nat -A PREROUTING -i wan -p udp -j DNAT --to-destination ${inside}`), run("-A FORWARD -i wan -o lan -p udp -j ACCEPT")]
			: []),
	];
}

export function topology(tag, { host = "home", player = "home", v6 = false, shared = false, second, quality, frozen } = {}) {
	const names = [];
	const ns = (name) => `sb${tag}-${name}`;
	const add = (name) => {
		names.push(ns(name));
		return [
			`ip netns add ${ns(name)}`,
			// Without IPv6 in the case, link-local addresses appearing late would only disturb the pages (ERR_NETWORK_CHANGED).
			...(v6 ? [] : [`ip netns exec ${ns(name)} sysctl -qw net.ipv6.conf.all.disable_ipv6=1 net.ipv6.conf.default.disable_ipv6=1`]),
			`ip -n ${ns(name)} link set lo up`,
		];
	};
	const lines = [
		...add("inet"),
		`ip -n ${ns("inet")} link add net type bridge`,
		`ip -n ${ns("inet")} addr add ${site.v4}/24 dev net`,
		`ip -n ${ns("inet")} addr add 198.51.100.11/24 dev net`,
		// Homes reach each other over IPv6 through this «internet», so it has to pass their packets on.
		...(v6 ? [`ip -n ${ns("inet")} addr add ${site.v6}/48 dev net nodad`, `ip netns exec ${ns("inet")} sysctl -qw net.ipv6.conf.all.forwarding=1`] : []),
		`ip -n ${ns("inet")} link set net up`,
	];
	// A router with one computer behind it: wan 198.51.100.<n>, lan 192.168.<n>.0/24.
	const network = (name, n, kind) => {
		const router = ns(`${name}r`);
		lines.push(
			...add(`${name}r`),
			`ip link add wan netns ${router} type veth peer name ${name} netns ${ns("inet")}`,
			`ip -n ${ns("inet")} link set ${name} master net up`,
			`ip -n ${router} addr add 198.51.100.${n}/24 dev wan`,
			`ip -n ${router} link add lan type bridge`,
			`ip -n ${router} addr add 192.168.${n}.1/24 dev lan`,
			`ip -n ${router} link set wan up`,
			`ip -n ${router} link set lan up`,
			`ip netns exec ${router} sysctl -qw net.ipv4.ip_forward=1`,
			...nat(router, `192.168.${n}.10`, kind),
		);
		if (v6)
			lines.push(
				`ip netns exec ${router} sysctl -qw net.ipv6.conf.all.forwarding=1`,
				`ip -n ${router} addr add 2001:db8:ffff::${n}/48 dev wan nodad`,
				`ip -n ${router} addr add 2001:db8:${n}::1/64 dev lan nodad`,
				`ip -n ${ns("inet")} route add 2001:db8:${n}::/48 via 2001:db8:ffff::${n}`,
				`ip netns exec ${router} ip6tables -P FORWARD DROP`,
				// "dead": the router hands out IPv6 addresses, but nothing gets through. Common after a provider's change.
				...(v6 === "dead"
					? []
					: [
							`ip netns exec ${router} ip6tables -A FORWARD -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT`,
							`ip netns exec ${router} ip6tables -A FORWARD -i lan -o wan -j ACCEPT`,
						]),
				`ip -n ${router} -6 route add default via ${site.v6}`,
			);
	};
	const computer = (name, net, n, device, last, primary = true) => {
		const router = ns(`${net}r`);
		lines.push(
			`ip link add ${device} netns ${ns(name)} type veth peer name ${device}-${name} netns ${router}`,
			`ip -n ${router} link set ${device}-${name} master lan up`,
			`ip -n ${ns(name)} addr add 192.168.${n}.${last}/24 dev ${device}`,
			`ip -n ${ns(name)} link set ${device} up`,
			...(primary ? [`ip -n ${ns(name)} route add default via 192.168.${n}.1`] : []),
			...(v6 && primary
				? [`ip -n ${ns(name)} addr add 2001:db8:${n}::${last}/64 dev ${device} nodad`, `ip -n ${ns(name)} -6 route add default via 2001:db8:${n}::1`]
				: []),
		);
	};
	network("host", 20, host);
	lines.push(...add("host"));
	computer("host", "host", 20, "eth0", 10);
	lines.push(...add("player"));
	if (shared) computer("player", "host", 20, "eth0", 11);
	else {
		network("home", 30, player);
		computer("player", "home", 30, "eth0", 10);
	}
	if (second) {
		network("cell", 40, second);
		computer("player", "cell", 40, "eth1", 10, false);
	}
	// A poor link in both directions, e.g. a train: delay, jitter and lost packets.
	if (quality)
		lines.push(
			`ip netns exec ${ns("player")} tc qdisc add dev eth0 root netem ${quality}`,
			`ip netns exec ${ns("homer")} tc qdisc add dev lan root netem ${quality}`,
		);
	const remove = () => {
		for (const name of names)
			try {
				for (const pid of sh(`ip netns pids ${name}`).split("\n").filter(Boolean)) process.kill(Number(pid), "SIGKILL");
				sh(`ip netns del ${name}`);
			} catch {
				// Already gone.
			}
	};
	try {
		for (const line of lines)
			try {
				sh(line);
			} catch (error) {
				throw Error(`${line}: ${String(error.stderr).trim()}`);
			}
	} catch (error) {
		remove();
		throw error;
	}
	/**
	 * What some providers do to foreign servers: a TCP connection opened from now on carries a few packets of the
	 * answer and then goes silent in both directions without closing. UDP between players is not touched.
	 */
	function freeze(name, packets = 25) {
		const router = `ip netns exec ${ns(`${name}r`)}`;
		sh(`${router} sysctl -qw net.netfilter.nf_conntrack_acct=1; ${router} iptables -I FORWARD -p tcp -m connbytes --connbytes ${packets}: --connbytes-dir reply --connbytes-mode packets -j DROP`);
	}
	if (frozen) freeze(frozen);
	return {
		ns,
		remove,
		/** The player walks out of the Wi-Fi: the first network is gone, the mobile one takes over. */
		roam() {
			sh(`ip -n ${ns("player")} link set eth0 down; ip -n ${ns("player")} route replace default via 192.168.40.1 dev eth1`);
		},
		freeze,
		uplink(name, up) {
			sh(`ip -n ${ns(`${name}r`)} link set wan ${up ? "up" : "down"}`);
			if (up && v6) sh(`ip -n ${ns(`${name}r`)} -6 route replace default via ${site.v6}`);
		},
	};
}
