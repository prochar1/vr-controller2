import React, { useEffect, useRef, useState } from "react";
import {
  StyleSheet,
  Text,
  View,
  FlatList,
  TouchableOpacity,
  Alert,
} from "react-native";
import Video from "react-native-video";
import * as FileSystem from "expo-file-system";
import * as Network from "expo-network";
// Buffer polyfill for react-native (used by UDP code)
import { Buffer } from "buffer";
if (typeof global.Buffer === "undefined") global.Buffer = Buffer;

let dgram;
try {
  dgram = require("react-native-udp");
} catch (e) {
  dgram = null;
}

const UDP_PORT = 52000;
const DISCOVERY_PORT = 52001;
const VIDEO_FILENAME = "vr_show.mp4";

export default function App() {
  const [devices, setDevices] = useState([]); // {ip, playing, progress}
  const [duration, setDuration] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const videoRef = useRef(null);
  const timerRef = useRef(null);
  const sockRef = useRef(null);
  const sockSendRef = useRef(null);
  const sendReadyRef = useRef(false);
  const [videoUri, setVideoUri] = useState(null);

  useEffect(() => {
    if (!dgram) {
      console.warn(
        "react-native-udp not available. Use EAS prebuild or dev client.",
      );
      return;
    }
    const sock = dgram.createSocket("udp4");
    // create a single sending socket to reuse for sends
    try {
      if (!sockSendRef.current) {
        sockSendRef.current = dgram.createSocket("udp4");
        sockSendRef.current.on("error", (err) => {
          console.warn("send-socket error", err);
        });
        try {
          sockSendRef.current.bind(0);
          sockSendRef.current.once("listening", () => {
            sendReadyRef.current = true;
          });
        } catch (e) {
          console.warn("bind send-socket failed", e);
        }
      }
    } catch (e) {
      console.warn("create send socket failed", e);
    }
    sock.bind(DISCOVERY_PORT);
    sock.once("listening", () => {
      try {
        sock.setBroadcast(true);
      } catch (e) {}
    });

    sock.on("message", (msg, rinfo) => {
      const ip = rinfo.address;
      setDevices((prev) => {
        if (prev.find((d) => d.ip === ip)) return prev;
        const newDevice = { ip, name: ip, playing: false, progress: 0 };
        // resolve PTR via DNS-over-HTTPS to get hostname when available
        resolveHostname(ip)
          .then((host) => {
            if (host) {
              setDevices((cur) =>
                cur.map((c) => (c.ip === ip ? { ...c, name: host } : c)),
              );
            }
          })
          .catch(() => {});
        return [...prev, newDevice];
      });
    });

    sockRef.current = sock;
    // send discovery broadcast
    // run UDP discovery (legacy) and also run ping-scan of subnet
    sendDiscovery(sock);
    runPingScan();

    return () => {
      try {
        sock.close();
        try {
          if (sockSendRef.current) {
            sockSendRef.current.close();
            sockSendRef.current = null;
          }
        } catch (e) {}
      } catch (e) {}
    };
  }, []);

  useEffect(() => {
    // timer updates progress for playing devices (1s granularity)
    timerRef.current = setInterval(() => {
      setDevices((prev) =>
        prev.map((d) => {
          if (!d.playing) return d;
          if (!duration || d.progress >= duration)
            return { ...d, playing: false };
          return { ...d, progress: Math.min(d.progress + 1, duration) };
        }),
      );
    }, 1000);
    return () => clearInterval(timerRef.current);
  }, [duration]);

  useEffect(() => {
    // if selected changes, seek video to that device progress
    const dev = devices[selectedIndex];
    if (dev && videoRef.current && duration > 0) {
      try {
        videoRef.current.seek(dev.progress);
      } catch (e) {}
    }
  }, [selectedIndex, devices, duration]);

  const sendDiscovery = (sock) => {
    const msg = Buffer.from("DISCOVER");
    try {
      sock.send(msg, 0, msg.length, DISCOVERY_PORT, "255.255.255.255");
    } catch (e) {}
  };

  const runPingScan = async () => {
    // react-native-ping is a native module and was removed to avoid
    // peer-dependency conflicts during `npm install`.
    // If you need ICMP ping scanning, add `react-native-ping` back and
    // rebuild the dev-client / native app via EAS.
    try {
      const ip = await Network.getIpAddressAsync();
      const parts = ip.split(".");
      if (parts.length !== 4) return;
      const base = parts.slice(0, 3).join(".");
      // Best-effort: try connecting to common HTTP port to detect hosts.
      // This is a lightweight fallback and does not replace true ICMP ping.
      const probe = async (target) => {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 1000);
          // try HTTP on port 80
          const res = await fetch(`http://${target}:80/`, {
            method: "HEAD",
            signal: controller.signal,
          });
          clearTimeout(timeout);
          return res && (res.ok || res.type === "default");
        } catch (_) {
          return false;
        }
      };

      for (let i = 1; i < 255; i++) {
        const target = `${base}.${i}`;
        if (target === ip) continue;
        try {
          const ok = await probe(target);
          if (ok) {
            setDevices((prev) => {
              if (prev.find((d) => d.ip === target)) return prev;
              return [
                ...prev,
                { ip: target, name: target, playing: false, progress: 0 },
              ];
            });
          }
        } catch (_) {
          // ignore
        }
      }
    } catch (e) {
      console.warn("ping scan fallback failed", e);
    }
  };

  const resolveHostname = async (ip) => {
    try {
      const parts = ip.split(".").reverse().join(".");
      const name = parts + ".in-addr.arpa";
      const url = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=PTR`;
      const res = await fetch(url, {
        headers: { Accept: "application/dns-json" },
      });
      if (!res.ok) return null;
      const j = await res.json();
      if (j && j.Answer && j.Answer.length) {
        // data field may contain hostname with trailing dot
        const ans = j.Answer.find((a) => a.type === 12) || j.Answer[0];
        if (ans && ans.data) return ans.data.replace(/\.$/, "");
      }
    } catch (e) {
      // ignore
    }
    return null;
  };

  // locate video file: first check documentDirectory, then fallback to /sdcard/Download
  useEffect(() => {
    let mounted = true;
    const check = async () => {
      try {
        const docUri = FileSystem.documentDirectory + VIDEO_FILENAME;
        const info = await FileSystem.getInfoAsync(docUri);
        if (mounted && info.exists) {
          setVideoUri(docUri);
          return;
        }
      } catch (e) {}
      // fallback to common Android Download location
      const sdPath = "/sdcard/Download/" + VIDEO_FILENAME;
      const sdUri = "file://" + sdPath;
      if (mounted) setVideoUri(sdUri);
    };
    check();
    return () => {
      mounted = false;
    };
  }, []);

  const sendUdp = (ip, payload) => {
    if (!dgram) {
      Alert.alert(
        "UDP not available",
        "Use EAS prebuild or dev client to enable UDP.",
      );
      return;
    }
    try {
      // parse possible host:port (only IPv4 expected here)
      let host = ip;
      let port = UDP_PORT;
      const m = String(ip).match(/^(\d+\.\d+\.\d+\.\d+)(?::(\d+))?$/);
      if (m) {
        host = m[1];
        if (m[2]) port = parseInt(m[2], 10);
      }
      if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        console.warn("sendUdp: invalid port", port, "for ip", ip);
        return;
      }
      console.log("sendUdp ->", host, port, payload);
      const sender = sockSendRef.current;
      try {
        const msg = Buffer.from(payload);
        if (sender) {
          if (!sendReadyRef.current) {
            // attempt send even if not marked ready; RN-UDP may still accept
            sender.send(msg, 0, msg.length, port, host, (err) => {
              if (err) console.warn("UDP send error (not-ready)", err);
            });
          } else {
            sender.send(msg, 0, msg.length, port, host, (err) => {
              if (err) console.warn("UDP send error", err);
            });
          }
        } else {
          // fallback: temporary socket bound to ephemeral port
          const tmp = dgram.createSocket("udp4");
          try {
            tmp.bind(0);
          } catch (e) {}
          tmp.send(msg, 0, msg.length, port, host, (err) => {
            try {
              tmp.close();
            } catch (e) {}
            if (err) console.warn("UDP send error (tmp)", err);
          });
        }
      } catch (e) {
        console.warn("sendUdp send exception", e);
      }
    } catch (e) {
      console.warn("sendUdp exception", e);
    }
  };

  const toggleDevice = (index, start) => {
    setDevices((prev) => {
      const target = prev[index];
      if (target) sendUdp(target.ip, start ? "START" : "STOP");
      return prev.map((d, i) => (i === index ? { ...d, playing: start } : d));
    });
  };

  const globalToggle = (start) => {
    setDevices((prev) => {
      prev.forEach((d) => sendUdp(d.ip, start ? "START" : "STOP"));
      return prev.map((d) => ({ ...d, playing: start }));
    });
  };

  const onVideoLoad = (meta) => {
    setDuration(Math.floor(meta.duration));
  };

  return (
    <View style={styles.container}>
      <Text style={styles.title}>VR Controller — Prototype</Text>

      <View style={styles.videoContainer}>
        {videoUri ? (
          <Video
            ref={videoRef}
            source={{ uri: videoUri }}
            style={styles.video}
            paused={!(devices[selectedIndex] && devices[selectedIndex].playing)}
            onLoad={onVideoLoad}
            resizeMode="contain"
          />
        ) : (
          <View
            style={{ flex: 1, justifyContent: "center", alignItems: "center" }}
          >
            <Text style={{ color: "#fff" }}>
              Video not found: {VIDEO_FILENAME}
            </Text>
          </View>
        )}
        <Text style={styles.videoInfo}>
          Video: {VIDEO_FILENAME} — Duration: {duration}s
        </Text>
      </View>

      <View style={styles.controlsRow}>
        <TouchableOpacity
          style={styles.globalButton}
          onPress={() => globalToggle(true)}
        >
          <Text style={styles.buttonText}>START ALL</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.globalButton, { backgroundColor: "#b33" }]}
          onPress={() => globalToggle(false)}
        >
          <Text style={styles.buttonText}>STOP ALL</Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={devices}
        keyExtractor={(item) => item.ip}
        renderItem={({ item, index }) => (
          <TouchableOpacity
            onPress={() => setSelectedIndex(index)}
            style={[
              styles.deviceRow,
              selectedIndex === index && styles.deviceRowSelected,
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text style={styles.deviceTitle}>
                Brýle {index + 1} — {item.ip}
              </Text>
              <Text>
                Progress: {item.progress}s / {duration}s
              </Text>
              <View style={styles.progressBarBackground}>
                <View
                  style={[
                    styles.progressBarFill,
                    {
                      width: duration
                        ? `${(item.progress / duration) * 100}%`
                        : "0%",
                    },
                  ]}
                />
              </View>
            </View>
            <TouchableOpacity
              style={styles.smallButton}
              onPress={() => toggleDevice(index, true)}
            >
              <Text style={styles.buttonText}>Start</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.smallButton, { backgroundColor: "#b33" }]}
              onPress={() => toggleDevice(index, false)}
            >
              <Text style={styles.buttonText}>Stop</Text>
            </TouchableOpacity>
          </TouchableOpacity>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingTop: 40,
    paddingHorizontal: 12,
    backgroundColor: "#fff",
  },
  title: { fontSize: 18, fontWeight: "600", marginBottom: 12 },
  videoContainer: { height: 220, backgroundColor: "#000", marginBottom: 8 },
  video: { flex: 1 },
  videoInfo: { color: "#333", marginTop: 4 },
  controlsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginVertical: 8,
  },
  globalButton: {
    backgroundColor: "#2a9d8f",
    padding: 10,
    borderRadius: 6,
    flex: 1,
    marginHorizontal: 6,
    alignItems: "center",
  },
  buttonText: { color: "#fff", fontWeight: "600" },
  deviceRow: {
    flexDirection: "row",
    alignItems: "center",
    padding: 10,
    borderBottomWidth: 1,
    borderColor: "#eee",
  },
  deviceRowSelected: { backgroundColor: "#f0f8ff" },
  deviceTitle: { fontWeight: "600" },
  smallButton: {
    backgroundColor: "#2a9d8f",
    padding: 8,
    marginLeft: 6,
    borderRadius: 6,
  },
  progressBarBackground: {
    height: 6,
    backgroundColor: "#eee",
    borderRadius: 4,
    overflow: "hidden",
    marginTop: 6,
  },
  progressBarFill: { height: 6, backgroundColor: "#2a9d8f" },
});
