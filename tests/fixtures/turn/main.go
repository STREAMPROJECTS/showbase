// Local test fixture. Both its listener and all relay allocations bind to loopback.
package main

import (
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"sync"

	"github.com/pion/logging"
	"github.com/pion/turn/v5"
)

// Relay allocations may exchange datagrams only with other allocations made
// by this fixture. Direct packets and peer-reflexive shortcuts are discarded.
type isolatedGenerator struct {
	*turn.RelayAddressGeneratorStatic
	ports sync.Map
}
type isolatedConn struct {
	net.PacketConn
	network *isolatedGenerator
}

// This UDP-only fixture has no paths for incoming or outgoing TCP peers.
func (g *isolatedGenerator) AllocateListener(turn.AllocateListenerConfig) (net.Listener, net.Addr, error) {
	return nil, nil, errors.New("TCP allocations disabled")
}
func (g *isolatedGenerator) AllocateConn(turn.AllocateConnConfig) (net.Conn, error) {
	return nil, errors.New("TCP allocations disabled")
}
func (g *isolatedGenerator) AllocatePacketConn(cfg turn.AllocateListenerConfig) (net.PacketConn, net.Addr, error) {
	conn, addr, err := g.RelayAddressGeneratorStatic.AllocatePacketConn(cfg)
	if err != nil {
		return nil, nil, err
	}
	g.ports.Store(addr.String(), true)
	return &isolatedConn{conn, g}, addr, nil
}
func (c *isolatedConn) ReadFrom(buf []byte) (int, net.Addr, error) {
	for {
		n, addr, err := c.PacketConn.ReadFrom(buf)
		if err != nil {
			return n, addr, err
		}
		if _, allowed := c.network.ports.Load(addr.String()); allowed {
			return n, addr, nil
		}
	}
}
func (c *isolatedConn) WriteTo(buf []byte, addr net.Addr) (int, error) {
	if _, allowed := c.network.ports.Load(addr.String()); !allowed {
		return len(buf), nil
	}
	return c.PacketConn.WriteTo(buf, addr)
}
func (c *isolatedConn) Close() error {
	c.network.ports.Delete(c.LocalAddr().String())
	return c.PacketConn.Close()
}

func main() {
	secret := os.Getenv("SHOWBASE_FIXTURE_SECRET")
	if len(secret) < 32 {
		panic("missing ephemeral fixture secret")
	}
	listener, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		panic(err)
	}
	logs := logging.NewDefaultLoggerFactory()
	logs.Writer = io.Discard
	server, err := turn.NewServer(turn.ServerConfig{
		Realm:         "showbase.test",
		LoggerFactory: logs,
		EventHandler: turn.EventHandler{OnAllocationCreated: func(_, _ net.Addr, _, user, _ string, addr net.Addr, _ int) {
			user, _, _ = strings.Cut(user, "-")
			if user == "host" || user == "player" {
				fmt.Printf("%s %d\n", user, addr.(*net.UDPAddr).Port)
			}
		}},
		AuthHandler: turn.LongTermTURNRESTAuthHandler(secret, logs.NewLogger("auth")),
		PacketConnConfigs: []turn.PacketConnConfig{{
			PacketConn: listener,
			RelayAddressGenerator: &isolatedGenerator{RelayAddressGeneratorStatic: &turn.RelayAddressGeneratorStatic{
				RelayAddress: net.IPv4(127, 0, 0, 1),
				Address:      "127.0.0.1",
			}},
			PermissionHandler: func(_ net.Addr, peer net.IP) bool { return peer.IsLoopback() },
		}},
	})
	if err != nil {
		panic(err)
	}
	defer server.Close()
	fmt.Println(listener.LocalAddr().(*net.UDPAddr).Port)
	io.Copy(io.Discard, os.Stdin)
}
