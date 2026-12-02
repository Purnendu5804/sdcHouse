export type Direction = 'up' | 'down' | 'left' | 'right';

export interface PlayerPosition {
  x: number;
  y: number;
  username?: string;
  avatarId?: string;
  direction?: Direction;
  isMoving?: boolean;
}

export interface OfficeSceneConfig {
  username: string;
  avatarId: string;
  onMove: (pos: { x: number; y: number; direction: Direction; isMoving: boolean }) => void;
  onPositionChange: (pos: { x: number; y: number }) => void;
  initialOtherPlayers?: Record<string, PlayerPosition>;
}
