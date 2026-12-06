/**
 * hooks/useWebRTC.js 
 */

import { useEffect, useRef, useState, useCallback } from "react";
import { rtcAPI } from "../services/api";

// Used until the server sends its list (which can include a TURN relay).
const DEFAULT_ICE_SERVERS = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
];

const useWebRTC = (socket, roomCode, user) => {
  const [localStream, setLocalStream] = useState(null);
  const [peers, setPeers] = useState(new Map());
  const [isMuted, setIsMuted] = useState(false);
  const [isCamOff, setIsCamOff] = useState(false);
  const [isScreenSharing, setIsScreenSharing] = useState(false);

  const localStreamRef = useRef(null);
  const peerConnectionsRef = useRef({});
  const screenStreamRef = useRef(null);
  const iceServersRef = useRef(DEFAULT_ICE_SERVERS);

  // Get camera + mic 
  const initLocalStream = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      localStreamRef.current = stream;
      setLocalStream(stream);
      return stream;
    } catch (err) {
      console.error("Camera/mic access failed:", err);
      try {
        const audioOnly = await navigator.mediaDevices.getUserMedia({
          audio: true,
        });
        localStreamRef.current = audioOnly;
        setLocalStream(audioOnly);
        setIsCamOff(true);
        return audioOnly;
      } catch {
        return null;
      }
    }
  }, []);

  // Create one peer connection 

  const createPeerConnection = useCallback(
    (targetSocketId, targetName) => {
      const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });

      // Send discovered network paths to the remote peer via socket
      pc.onicecandidate = (event) => {
        if (event.candidate && socket) {
          socket.emit("ice-candidate", {
            targetSocketId,
            candidate: event.candidate,
          });
        }
      };

      
      pc.ontrack = (event) => {
        setPeers((prev) => {
          const updated = new Map(prev);
          updated.set(targetSocketId, {
            ...(updated.get(targetSocketId) || {}),
            socketId: targetSocketId,
            name: targetName,
            stream: event.streams[0],
          });
          return updated;
        });
      };

      // "disconnected" is often temporary (a network blip) and recovers by itself,
      // so only drop the peer when ICE has really failed.
      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === "failed") {
          console.warn(`Connection to ${targetName || targetSocketId} failed`);
          removePeer(targetSocketId);
        }
      };

      
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((track) => {
          pc.addTrack(track, localStreamRef.current);
        });
      }

      peerConnectionsRef.current[targetSocketId] = pc;
      return pc;
    },
    [socket],
  );

  // Caller: create and send an offer 

  const callPeer = useCallback(
    async (targetSocketId, targetName) => {
      const pc = createPeerConnection(targetSocketId, targetName);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit("offer", { targetSocketId, offer });
    },
    [createPeerConnection, socket],
  );

  // Callee: receive offer, send answer 

  const handleOffer = useCallback(
    async ({ offer, fromSocketId, fromName }) => {
      const pc = createPeerConnection(fromSocketId, fromName);
      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit("answer", { targetSocketId: fromSocketId, answer });
    },
    [createPeerConnection, socket],
  );

  // Caller: receive answer 

  const handleAnswer = useCallback(async ({ answer, fromSocketId }) => {
    const pc = peerConnectionsRef.current[fromSocketId];
    if (pc) await pc.setRemoteDescription(new RTCSessionDescription(answer));
  }, []);

  // Both sides: handle incoming ICE candidates 

  const handleIceCandidate = useCallback(
    async ({ candidate, fromSocketId }) => {
      const pc = peerConnectionsRef.current[fromSocketId];
      if (pc && candidate) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (err) {
          console.warn("ICE candidate add failed (usually harmless):", err);
        }
      }
    },
    [],
  );

  // Remove a peer (left or disconnected) 

  const removePeer = useCallback((socketId) => {
    peerConnectionsRef.current[socketId]?.close();
    delete peerConnectionsRef.current[socketId];
    setPeers((prev) => {
      const updated = new Map(prev);
      updated.delete(socketId);
      return updated;
    });
  }, []);

  // Media controls 

  
  const toggleMic = useCallback(() => {
    const track = localStreamRef.current?.getAudioTracks()[0];
    if (track) {
      track.enabled = !track.enabled;
      setIsMuted(!track.enabled);
    }
  }, []);

  const toggleCam = useCallback(() => {
    const track = localStreamRef.current?.getVideoTracks()[0];
    if (track) {
      track.enabled = !track.enabled;
      setIsCamOff(!track.enabled);
    }
  }, []);

  
  const toggleScreenShare = useCallback(async () => {
    if (isScreenSharing) {
      const camTrack = localStreamRef.current?.getVideoTracks()[0];
      Object.values(peerConnectionsRef.current).forEach((pc) => {
        const sender = pc.getSenders().find((s) => s.track?.kind === "video");
        if (sender && camTrack) sender.replaceTrack(camTrack);
      });
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
      setIsScreenSharing(false);
    } else {
      try {
        const screenStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
        });
        screenStreamRef.current = screenStream;
        const screenTrack = screenStream.getVideoTracks()[0];
        Object.values(peerConnectionsRef.current).forEach((pc) => {
          const sender = pc.getSenders().find((s) => s.track?.kind === "video");
          if (sender) sender.replaceTrack(screenTrack);
        });
        screenTrack.onended = () => toggleScreenShare();
        setIsScreenSharing(true);
      } catch (err) {
        console.error("Screen share failed:", err);
      }
    }
  }, [isScreenSharing]);

  // Main effect: join room + wire socket events 

  useEffect(() => {
    if (!socket || !roomCode || !user) return;
    let mounted = true;

    const setup = async () => {
      const [stream] = await Promise.all([
        initLocalStream(),
        rtcAPI
          .iceServers()
          .then(({ data }) => {
            if (data.iceServers?.length) iceServersRef.current = data.iceServers;
          })
          .catch(() => {}), // keep the STUN defaults
      ]);
      if (!mounted || !stream) return;

      socket.on("room-participants", (participants) => {
        participants.forEach(({ socketId, name }) => {
          if (socketId !== socket.id) callPeer(socketId, name);
        });
      });

    
      socket.on("user-joined", ({ socketId, name }) => {
        setPeers((prev) => {
          const updated = new Map(prev);
          if (!updated.has(socketId))
            updated.set(socketId, { socketId, name, stream: null });
          return updated;
        });
      });

      socket.on("offer", handleOffer);
      socket.on("answer", handleAnswer);
      socket.on("ice-candidate", handleIceCandidate);
      socket.on("user-left", ({ socketId }) => removePeer(socketId));

      // After a reconnect the socket has a new id and is no longer in the room on the
      // server, so drop the old connections and join again. Everyone re-connects to us.
      socket.on("connect", rejoin);

      socket.emit("join-room", { roomId: roomCode });
    };

    const rejoin = () => {
      Object.keys(peerConnectionsRef.current).forEach((id) => removePeer(id));
      socket.emit("join-room", { roomId: roomCode });
    };

    setup();

    return () => {
      mounted = false;
      
      socket.off("room-participants");
      socket.off("user-joined");
      socket.off("offer");
      socket.off("answer");
      socket.off("ice-candidate");
      socket.off("user-left");
      socket.off("connect", rejoin);
    };
    
  }, [socket, roomCode, user?._id]);

  
    useEffect(() => {
      return () => {
        localStreamRef.current?.getTracks().forEach((t) => t.stop());
        Object.values(peerConnectionsRef.current).forEach((pc) => pc.close());
        peerConnectionsRef.current = {};
      };
    }, []); 

  return {
    localStream,
    peers,
    isMuted,
    isCamOff,
    isScreenSharing,
    toggleMic,
    toggleCam,
    toggleScreenShare,
  };
};

export default useWebRTC;
