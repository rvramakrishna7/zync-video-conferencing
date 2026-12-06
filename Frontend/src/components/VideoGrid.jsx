/**
 * components/VideoGrid.jsx
 *
 * Fits every tile inside the visible area, like a video call should: no scrolling.
 * The grid measures its own box and picks the column count that gives the biggest tiles.
 */

import { useEffect, useRef, useState } from "react";
import { Box } from "@mui/material";
import VideoTile from "./VideoTile";

const GAP = 12; // px between tiles
const MAX_ASPECT = 16 / 9;

// Keep tiles between a minimum shape and 16:9. Wide screens never get tall tiles (min 4:3);
// portrait phones may use up to 3:4 so a face fills the tile.
const clampAspect = (w, h, minAspect) => {
  const aspect = w / h;
  if (aspect > MAX_ASPECT) return { width: h * MAX_ASPECT, height: h };
  if (aspect < minAspect) return { width: w, height: w / minAspect };
  return { width: w, height: h };
};

// Try every column count and keep the one with the largest tile area.
const bestLayout = (count, width, height) => {
  const minAspect = width >= height ? 4 / 3 : 3 / 4;
  let best = { width: 0, height: 0 };
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const cellW = (width - GAP * (cols - 1)) / cols;
    const cellH = (height - GAP * (rows - 1)) / rows;
    if (cellW <= 0 || cellH <= 0) continue;
    const tile = clampAspect(cellW, cellH, minAspect);
    if (tile.width * tile.height > best.width * best.height) best = tile;
  }
  return best;
};

const VideoGrid = ({ localStream, peers, isMuted, isCamOff, localUser }) => {
  const boxRef = useRef(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize({ width, height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const peersArray = Array.from(peers.values());
  const tile = bestLayout(1 + peersArray.length, size.width, size.height);
  const tileSx = { width: Math.floor(tile.width), height: Math.floor(tile.height) };

  return (
    <Box sx={{ flex: 1, minWidth: 0, minHeight: 0, p: { xs: 1.5, sm: 2 }, display: "flex" }}>
      <Box
        ref={boxRef}
        sx={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "center",
          alignContent: "center",
          gap: `${GAP}px`,
          overflow: "hidden",
        }}
      >
        {size.width > 0 && (
          <>
            {/* Local user tile, always first */}
            <Box sx={tileSx}>
              <VideoTile
                stream={localStream}
                name={localUser?.name || "You"}
                isMuted={isMuted}
                isCamOff={isCamOff}
                isLocal={true}
              />
            </Box>

            {/* Remote peers */}
            {peersArray.map((peer) => (
              <Box sx={tileSx} key={peer.socketId}>
                <VideoTile
                  stream={peer.stream}
                  name={peer.name}
                  isMuted={false}
                  isCamOff={!peer.stream}
                  isLocal={false}
                />
              </Box>
            ))}
          </>
        )}
      </Box>
    </Box>
  );
};

export default VideoGrid;
