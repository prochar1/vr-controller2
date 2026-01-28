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

  useEffect(() => {
    if (!dgram) {
      console.warn(
        "react-native-udp not available. Use EAS prebuild or dev client.",
      );
      return;
    }
    const sock = dgram.createSocket("udp4");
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
        return [...prev, { ip, playing: false, progress: 0 }];
      });
    });

    sockRef.current = sock;
    // send discovery broadcast
    sendDiscovery(sock);

    return () => {
      try {
        sock.close();
      } catch (e) {}
    };
  }, []);

  useEffect(() => {
    // timer updates progress for playing devices
    timerRef.current = setInterval(() => {
      setDevices((prev) =>
        prev.map((d) => {
          if (!d.playing) return d;
          const next = Math.min(d.progress + 1, duration || d.progress + 1);
          return { ...d, progress: next };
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

  const sendUdp = (ip, payload) => {
    if (!dgram || !sockRef.current) {
      Alert.alert(
        "UDP not available",
        "Use EAS prebuild or dev client to enable UDP.",
      );
      return;
    }
    const sock = dgram.createSocket("udp4");
    const msg = Buffer.from(payload);
    sock.send(msg, 0, msg.length, UDP_PORT, ip, (err) => {
      try {
        sock.close();
      } catch (e) {}
      if (err) console.warn("UDP send error", err);
    });
  };

  const toggleDevice = (index, start) => {
    setDevices((prev) =>
      prev.map((d, i) => (i === index ? { ...d, playing: start } : d)),
    );
    const d = devices[index];
    if (d) sendUdp(d.ip, start ? "START" : "STOP");
  };

  const globalToggle = (start) => {
    setDevices((prev) => prev.map((d) => ({ ...d, playing: start })));
    devices.forEach((d) => sendUdp(d.ip, start ? "START" : "STOP"));
  };

  const onVideoLoad = (meta) => {
    setDuration(Math.floor(meta.duration));
  };

  const videoUri = FileSystem.documentDirectory + VIDEO_FILENAME;

  return (
    <View style={styles.container}>
      <Text style={styles.title}>VR Controller — Prototype</Text>

      <View style={styles.videoContainer}>
        <Video
          ref={videoRef}
          source={{ uri: videoUri }}
          style={styles.video}
          paused={!(devices[selectedIndex] && devices[selectedIndex].playing)}
          onLoad={onVideoLoad}
          resizeMode="contain"
        />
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
              <Text>Progress: {item.progress}s</Text>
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
});
