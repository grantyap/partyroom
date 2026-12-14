import { expect, type Page } from "@playwright/test";

export async function observeAudio(page: Page, tcpOnly = false) {
  await page.addInitScript((tcpOnly) => {
    const peers = new Set<RTCPeerConnection>();
    // Candidates can arrive in the SDP or later via trickle ICE. Withhold UDP
    // from one browser without changing the host firewall or mocking the transport.
    RTCPeerConnection.prototype.setRemoteDescription = new Proxy(
      RTCPeerConnection.prototype.setRemoteDescription,
      {
        apply(set, peer, args) {
          peers.add(peer);
          const [description] = args;
          if (tcpOnly && description.sdp) {
            args[0] = {
              type: description.type,
              sdp: description.sdp.replace(/^a=candidate:.* udp .*\r?\n/gim, ""),
            };
          }
          return Reflect.apply(set, peer, args);
        },
      },
    );
    if (tcpOnly) {
      RTCPeerConnection.prototype.addIceCandidate = new Proxy(
        RTCPeerConnection.prototype.addIceCandidate,
        {
          apply(add, peer, args) {
            if (/ udp /i.test(args[0]?.candidate)) return Promise.resolve();
            return Reflect.apply(add, peer, args);
          },
        },
      );
    }

    Object.defineProperty(window, "testInboundAudio", {
      value: async () => {
        const streams = [];
        for (const peer of peers) {
          if (peer.connectionState !== "connected") continue;
          const stats = await peer.getStats();
          for (const report of stats.values()) {
            if (report.type !== "inbound-rtp" || report.kind !== "audio") continue;
            const transport = stats.get(report.transportId);
            const pair = stats.get(transport?.selectedCandidatePairId);
            const remote = stats.get(pair?.remoteCandidateId);
            if (pair?.state !== "succeeded" || !remote) continue;
            streams.push({
              id: report.id,
              bytes: report.bytesReceived,
              protocol: remote.protocol,
              port: remote.port,
            });
          }
        }
        return streams;
      },
    });
  }, tcpOnly);
}

export async function expectLiveAudio(page: Page, protocol: "udp" | "tcp", count = 1) {
  const previous = new Map<string, number>();
  await expect
    .poll(async () => {
      const streams = await page.evaluate(() => Reflect.get(window, "testInboundAudio")());
      const flowing = [];
      for (const stream of streams) {
        const last = previous.get(stream.id);
        previous.set(stream.id, stream.bytes);
        if (last !== undefined && stream.bytes > last) {
          flowing.push({ protocol: stream.protocol, port: stream.port });
        }
      }
      return flowing;
    })
    .toEqual(Array(count).fill({ protocol, port: protocol === "udp" ? 7882 : 7881 }));
}
