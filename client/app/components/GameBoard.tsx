'use client';

import { useEffect, useRef } from 'react';
import type Phaser from 'phaser';
import type { OfficeScene } from '../game/OfficeScene';
import type { Direction, PlayerPosition } from '../game/types';

interface GameBoardProps {
  username: string;
  avatarId: string;
  otherPlayers: Record<string, PlayerPosition>;
  onMove: (pos: { x: number; y: number; direction: Direction; isMoving: boolean }) => void;
  onPositionChange: (pos: { x: number; y: number }) => void;
}

export default function GameBoard({
  username,
  avatarId,
  otherPlayers,
  onMove,
  onPositionChange,
}: GameBoardProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const gameRef = useRef<Phaser.Game | null>(null);
  const sceneRef = useRef<OfficeScene | null>(null);

  const onMoveRef = useRef(onMove);
  const onPositionChangeRef = useRef(onPositionChange);
  const otherPlayersRef = useRef(otherPlayers);

  useEffect(() => {
    onMoveRef.current = onMove;
  }, [onMove]);

  useEffect(() => {
    onPositionChangeRef.current = onPositionChange;
  }, [onPositionChange]);

  useEffect(() => {
    otherPlayersRef.current = otherPlayers;
    sceneRef.current?.syncRemotePlayers(otherPlayers);
  }, [otherPlayers]);

  // Disable Phaser keyboard capture whenever an HTML input/textarea is focused (e.g., ChatBox)
  useEffect(() => {
    const handleFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        sceneRef.current?.setInputEnabled(false);
      }
    };

    const handleFocusOut = () => {
      // Defer check so document.activeElement reflects the newly focused element
      setTimeout(() => {
        const active = document.activeElement as HTMLElement | null;
        const isTyping =
          active &&
          (active.tagName === 'INPUT' ||
            active.tagName === 'TEXTAREA' ||
            active.isContentEditable);
        sceneRef.current?.setInputEnabled(!isTyping);
      }, 0);
    };

    window.addEventListener('focusin', handleFocusIn);
    window.addEventListener('focusout', handleFocusOut);
    return () => {
      window.removeEventListener('focusin', handleFocusIn);
      window.removeEventListener('focusout', handleFocusOut);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const initPhaser = async () => {
      if (!containerRef.current) return;

      const PhaserModule = await import('phaser');
      const PhaserLib = PhaserModule.default ?? PhaserModule;
      const { OfficeScene: SceneClass } = await import('../game/OfficeScene');

      if (cancelled || !containerRef.current) return;

      const scene = new SceneClass({
        username,
        avatarId,
        initialOtherPlayers: otherPlayersRef.current,
        onMove: (pos) => onMoveRef.current(pos),
        onPositionChange: (pos) => onPositionChangeRef.current(pos),
      });

      const game = new PhaserLib.Game({
        type: PhaserLib.AUTO,
        parent: containerRef.current,
        width: containerRef.current.clientWidth || window.innerWidth,
        height: containerRef.current.clientHeight || window.innerHeight,
        backgroundColor: '#0f172a',
        pixelArt: true,
        roundPixels: true,
        scale: {
          mode: PhaserLib.Scale.RESIZE,
          autoCenter: PhaserLib.Scale.CENTER_BOTH,
        },
        physics: {
          default: 'arcade',
          arcade: {
            gravity: { x: 0, y: 0 },
            debug: false,
          },
        },
        scene: [scene],
      });

      sceneRef.current = scene;
      gameRef.current = game;
    };

    initPhaser();

    return () => {
      cancelled = true;
      sceneRef.current = null;
      if (gameRef.current) {
        gameRef.current.destroy(true);
        gameRef.current = null;
      }
    };
  }, [username, avatarId]);

  return (
    <div
      ref={containerRef}
      onMouseDown={() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        sceneRef.current?.setInputEnabled(true);
      }}
      className="w-full h-full overflow-hidden bg-[#0f172a]"
    />
  );
}
