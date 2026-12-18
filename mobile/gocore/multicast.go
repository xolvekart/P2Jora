package mobilecore

import (
	"net"

	"golang.org/x/net/ipv4"
)

func joinMulticast(udp *net.UDPConn, ifc *net.Interface) {
	pc := ipv4.NewPacketConn(udp)
	_ = pc.JoinGroup(ifc, &net.UDPAddr{IP: net.ParseIP(multicastGroup)})
}
