import * as Phaser from 'phaser';
import type { Direction, OfficeSceneConfig, PlayerPosition } from './types';

interface TiledTilesetMeta {
  name: string;
  firstgid: number;
  tilecount: number;
}

interface TiledObject {
  id: number;
  gid?: number;
  x: number;
  y: number;
  width: number;
  height: number;
  visible?: boolean;
}

interface RemotePlayerEntity {
  sprite: Phaser.GameObjects.Sprite;
  label: Phaser.GameObjects.Text;
  targetX: number;
  targetY: number;
  direction: Direction;
  isMoving: boolean;
  avatarId: string;
  username: string;
}

const AVATAR_SPECS: Record<string, { path: string; frameSize: number }> = {
  avatar_1: { path: '/sprites/avatar_1.png', frameSize: 64 },
  avatar_2: { path: '/sprites/avatar_2.png', frameSize: 59 },
  avatar_3: { path: '/sprites/avatar_3.png', frameSize: 64 },
  avatar_4: { path: '/sprites/avatar_4.png', frameSize: 64 },
};

const TILESET_ASSETS: Array<{ key: string; path: string }> = [
  { key: 'FloorAndGround', path: '/assets/map/FloorAndGround.png' },
  { key: 'Modern_Office_Black_Shadow', path: '/assets/tileset/Modern_Office_Black_Shadow.png' },
  { key: 'Generic', path: '/assets/tileset/Generic.png' },
  { key: 'Basement', path: '/assets/tileset/Basement.png' },
];

const FALLBACK_OBJECT_SPRITES: Record<string, string> = {
  Chair: '/sprites/Chair.png',
  Whiteboard: '/sprites/Board.png',
  VendingMachine: '/sprites/Vending-Machine.png',
};

const COLLIDING_OBJECT_LAYERS = new Set([
  'Wall',
  'ObjectsOnCollide',
  'GenericObjectsOnCollide',
  'Computer',
  'Whiteboard',
  'VendingMachine',
]);

const FLOOR_DEPTH_OBJECT_LAYERS = new Set(['Basement', 'Objects', 'GenericObjects']);

const PLAYER_SPEED = 200;
const PLAYER_DISPLAY_SIZE = 38;
const SPAWN_X = 705;
const SPAWN_Y = 500;
const MOVE_EMIT_INTERVAL_MS = 55; // ~18 emits/sec
const TILED_GID_MASK = 0x1fffffff;
const TILED_FLIP_H = 0x80000000;
const TILED_FLIP_V = 0x40000000;

export class OfficeScene extends Phaser.Scene {
  private configData: OfficeSceneConfig;
  private player!: Phaser.Physics.Arcade.Sprite;
  private playerLabel!: Phaser.GameObjects.Text;
  private cursors!: Phaser.Types.Input.Keyboard.CursorKeys;
  private wasd!: {
    W: Phaser.Input.Keyboard.Key;
    A: Phaser.Input.Keyboard.Key;
    S: Phaser.Input.Keyboard.Key;
    D: Phaser.Input.Keyboard.Key;
  };

  private currentDirection: Direction = 'down';
  private wasMoving = false;
  private lastEmitTime = 0;
  private inputEnabled = true;

  private remotePlayers = new Map<string, RemotePlayerEntity>();
  private pendingOtherPlayers: Record<string, PlayerPosition> = {};
  private isSceneReady = false;

  constructor(config: OfficeSceneConfig) {
    super({ key: 'OfficeScene' });
    this.configData = config;
    if (config.initialOtherPlayers) {
      this.pendingOtherPlayers = config.initialOtherPlayers;
    }
  }

  preload(): void {
    this.load.tilemapTiledJSON('office-map', '/assets/map/map.json');

    for (const ts of TILESET_ASSETS) {
      this.load.spritesheet(ts.key, ts.path, {
        frameWidth: 32,
        frameHeight: 32,
      });
    }

    for (const [layerName, path] of Object.entries(FALLBACK_OBJECT_SPRITES)) {
      this.load.image(`fallback_${layerName}`, path);
    }

    for (const [avatarKey, spec] of Object.entries(AVATAR_SPECS)) {
      this.load.spritesheet(avatarKey, spec.path, {
        frameWidth: spec.frameSize,
        frameHeight: spec.frameSize,
      });
    }
  }

  create(): void {
    const map = this.make.tilemap({ key: 'office-map' });
    const floorTileset = map.addTilesetImage('FloorAndGround', 'FloorAndGround');

    const groundLayer = floorTileset
      ? map.createLayer('Ground', floorTileset, 0, 0)
      : null;

    if (groundLayer) {
      groundLayer.setCollisionByProperty({ collides: true });
      groundLayer.setDepth(0);
    }

    const collidableGroup = this.physics.add.staticGroup();
    this.renderObjectLayers(map, collidableGroup);

    this.createAvatarAnimations();

    const avatarKey = this.resolveAvatarKey(this.configData.avatarId);
    this.player = this.physics.add.sprite(SPAWN_X, SPAWN_Y, avatarKey, 0);
    this.configureAvatarSprite(this.player, avatarKey, true);

    this.playerLabel = this.createNameLabel(SPAWN_X, SPAWN_Y, this.configData.username || 'Me');

    this.physics.world.setBounds(0, 0, map.widthInPixels, map.heightInPixels);
    this.player.setCollideWorldBounds(true);

    if (groundLayer) {
      this.physics.add.collider(this.player, groundLayer);
    }
    this.physics.add.collider(this.player, collidableGroup);

    const camera = this.cameras.main;
    camera.setBounds(0, 0, map.widthInPixels, map.heightInPixels);
    camera.setZoom(1.5);
    camera.setRoundPixels(true);
    camera.startFollow(this.player, true, 0.12, 0.12);

    if (this.input.keyboard) {
      this.cursors = this.input.keyboard.createCursorKeys();
      this.wasd = {
        W: this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.W, false),
        A: this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.A, false),
        S: this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.S, false),
        D: this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.D, false),
      };
    }

    this.isSceneReady = true;
    this.syncRemotePlayers(this.pendingOtherPlayers);

    // Broadcast initial spawn coordinates to server & React proximity hook
    this.configData.onPositionChange({ x: SPAWN_X, y: SPAWN_Y });
    this.configData.onMove({
      x: SPAWN_X,
      y: SPAWN_Y,
      direction: this.currentDirection,
      isMoving: false,
    });
  }

  public setInputEnabled(enabled: boolean): void {
    this.inputEnabled = enabled;
    if (this.input.keyboard) {
      this.input.keyboard.enabled = enabled;
      if (!enabled) {
        this.input.keyboard.resetKeys();
      }
    }
    if (!enabled && this.player?.body) {
      this.player.setVelocity(0, 0);
    }
  }

  public syncRemotePlayers(otherPlayers: Record<string, PlayerPosition>): void {
    this.pendingOtherPlayers = otherPlayers;
    if (!this.isSceneReady) return;

    const activeIds = new Set(Object.keys(otherPlayers));

    // Remove disconnected players
    for (const [id, entity] of this.remotePlayers.entries()) {
      if (!activeIds.has(id)) {
        entity.sprite.destroy();
        entity.label.destroy();
        this.remotePlayers.delete(id);
      }
    }

    // Add or update remote players
    for (const [id, data] of Object.entries(otherPlayers)) {
      const avatarKey = this.resolveAvatarKey(data.avatarId);
      const direction: Direction = data.direction || 'down';
      const username = data.username || 'Guest';
      const existing = this.remotePlayers.get(id);

      if (!existing) {
        const sprite = this.add.sprite(data.x, data.y, avatarKey, this.idleFrameFor(direction));
        this.configureAvatarSprite(sprite, avatarKey, false);
        const label = this.createNameLabel(data.x, data.y, username);

        this.remotePlayers.set(id, {
          sprite,
          label,
          targetX: data.x,
          targetY: data.y,
          direction,
          isMoving: Boolean(data.isMoving),
          avatarId: avatarKey,
          username,
        });
      } else {
        existing.targetX = data.x;
        existing.targetY = data.y;
        existing.direction = direction;
        existing.isMoving = Boolean(data.isMoving);

        if (existing.avatarId !== avatarKey) {
          existing.avatarId = avatarKey;
          existing.sprite.setTexture(avatarKey, this.idleFrameFor(direction));
          this.configureAvatarSprite(existing.sprite, avatarKey, false);
        }
        if (existing.username !== username) {
          existing.username = username;
          existing.label.setText(username);
        }
      }
    }
  }

  update(time: number, delta: number): void {
    if (!this.isSceneReady || !this.player) return;

    this.updateLocalPlayer(time);
    this.updateRemotePlayers(delta);
  }

  private updateLocalPlayer(time: number): void {
    const isTypingInDom =
      typeof document !== 'undefined' &&
      document.activeElement instanceof HTMLElement &&
      (document.activeElement.tagName === 'INPUT' ||
        document.activeElement.tagName === 'TEXTAREA' ||
        document.activeElement.isContentEditable);

    if (!this.inputEnabled || isTypingInDom || !this.cursors || !this.wasd) {
      this.player.setVelocity(0, 0);
      this.playIdle(this.player, this.resolveAvatarKey(this.configData.avatarId), this.currentDirection);
      if (this.wasMoving) {
        this.wasMoving = false;
        this.emitMovement(time, false);
      }
      this.syncLabelPosition(this.playerLabel, this.player);
      return;
    }

    let vx = 0;
    let vy = 0;

    if (this.cursors.left.isDown || this.wasd.A.isDown) vx -= 1;
    if (this.cursors.right.isDown || this.wasd.D.isDown) vx += 1;
    if (this.cursors.up.isDown || this.wasd.W.isDown) vy -= 1;
    if (this.cursors.down.isDown || this.wasd.S.isDown) vy += 1;

    const isMoving = vx !== 0 || vy !== 0;

    if (isMoving) {
      const length = Math.hypot(vx, vy);
      this.player.setVelocity((vx / length) * PLAYER_SPEED, (vy / length) * PLAYER_SPEED);

      if (Math.abs(vx) >= Math.abs(vy)) {
        this.currentDirection = vx < 0 ? 'left' : 'right';
      } else {
        this.currentDirection = vy < 0 ? 'up' : 'down';
      }

      const avatarKey = this.resolveAvatarKey(this.configData.avatarId);
      const animKey = `${avatarKey}_walk_${this.currentDirection}`;
      if (this.player.anims.currentAnim?.key !== animKey || !this.player.anims.isPlaying) {
        this.player.play(animKey, true);
      }
    } else {
      this.player.setVelocity(0, 0);
      this.playIdle(
        this.player,
        this.resolveAvatarKey(this.configData.avatarId),
        this.currentDirection
      );
    }

    // Y-depth sorting
    this.player.setDepth(this.player.y);
    this.syncLabelPosition(this.playerLabel, this.player);

    if (isMoving) {
      this.configData.onPositionChange({
        x: Math.round(this.player.x),
        y: Math.round(this.player.y),
      });
      if (time - this.lastEmitTime >= MOVE_EMIT_INTERVAL_MS) {
        this.emitMovement(time, true);
      }
    } else if (this.wasMoving) {
      this.configData.onPositionChange({
        x: Math.round(this.player.x),
        y: Math.round(this.player.y),
      });
      this.emitMovement(time, false);
    }

    this.wasMoving = isMoving;
  }

  private emitMovement(time: number, isMoving: boolean): void {
    this.lastEmitTime = time;
    this.configData.onMove({
      x: Math.round(this.player.x),
      y: Math.round(this.player.y),
      direction: this.currentDirection,
      isMoving,
    });
  }

  private updateRemotePlayers(delta: number): void {
    const lerpFactor = Phaser.Math.Clamp(1 - Math.exp(-12 * (delta / 1000)), 0, 1);

    for (const entity of this.remotePlayers.values()) {
      const dx = entity.targetX - entity.sprite.x;
      const dy = entity.targetY - entity.sprite.y;
      const dist = Math.hypot(dx, dy);

      if (dist > 0.5) {
        entity.sprite.x = Phaser.Math.Linear(entity.sprite.x, entity.targetX, lerpFactor);
        entity.sprite.y = Phaser.Math.Linear(entity.sprite.y, entity.targetY, lerpFactor);
      } else {
        entity.sprite.x = entity.targetX;
        entity.sprite.y = entity.targetY;
      }

      entity.sprite.setDepth(entity.sprite.y);
      this.syncLabelPosition(entity.label, entity.sprite);

      const shouldAnimateWalk = entity.isMoving || dist > 2;
      if (shouldAnimateWalk) {
        const animKey = `${entity.avatarId}_walk_${entity.direction}`;
        if (entity.sprite.anims.currentAnim?.key !== animKey || !entity.sprite.anims.isPlaying) {
          entity.sprite.play(animKey, true);
        }
      } else {
        this.playIdle(entity.sprite, entity.avatarId, entity.direction);
      }
    }
  }

  private renderObjectLayers(
    map: Phaser.Tilemaps.Tilemap,
    collidableGroup: Phaser.Physics.Arcade.StaticGroup
  ): void {
    const rawMap = this.cache.tilemap.get('office-map')?.data as
      | { tilesets?: TiledTilesetMeta[] }
      | undefined;
    const tilesets = (rawMap?.tilesets || [])
      .slice()
      .sort((a, b) => a.firstgid - b.firstgid);

    const loadedTilesetKeys = new Set(TILESET_ASSETS.map((t) => t.key));

    for (const objectLayer of map.objects) {
      const layerName = objectLayer.name;
      const shouldCollide = COLLIDING_OBJECT_LAYERS.has(layerName);
      const isFloorDecor = FLOOR_DEPTH_OBJECT_LAYERS.has(layerName);
      const objects = (objectLayer.objects || []) as TiledObject[];

      for (const obj of objects) {
        if (obj.visible === false || !obj.gid) continue;

        const cleanGid = obj.gid & TILED_GID_MASK;
        const flipX = Boolean(obj.gid & TILED_FLIP_H);
        const flipY = Boolean(obj.gid & TILED_FLIP_V);

        const tileset = this.findTilesetForGid(tilesets, cleanGid);
        const centerX = obj.x + obj.width / 2;
        const centerY = obj.y - obj.height / 2;

        let gameObj: Phaser.GameObjects.Image | null = null;

        if (tileset && loadedTilesetKeys.has(tileset.name)) {
          const frame = cleanGid - tileset.firstgid;
          if (frame >= 0 && frame < tileset.tilecount) {
            gameObj = this.add.image(centerX, centerY, tileset.name, frame);
          }
        } else if (FALLBACK_OBJECT_SPRITES[layerName]) {
          gameObj = this.add.image(centerX, centerY, `fallback_${layerName}`);
          gameObj.setDisplaySize(obj.width, obj.height);
        }

        if (!gameObj) continue;

        gameObj.setFlip(flipX, flipY);
        gameObj.setDepth(isFloorDecor ? 1 : obj.y);

        if (shouldCollide) {
          collidableGroup.add(gameObj);
          const body = gameObj.body as Phaser.Physics.Arcade.StaticBody | undefined;
          if (body) {
            body.setSize(obj.width, Math.max(12, obj.height * 0.65));
            body.setOffset(
              (gameObj.displayWidth - obj.width) / 2,
              gameObj.displayHeight - Math.max(12, obj.height * 0.65)
            );
            body.updateFromGameObject();
          }
        }
      }
    }
  }

  private findTilesetForGid(
    sortedTilesets: TiledTilesetMeta[],
    gid: number
  ): TiledTilesetMeta | undefined {
    let match: TiledTilesetMeta | undefined;
    for (const ts of sortedTilesets) {
      if (ts.firstgid <= gid) {
        match = ts;
      } else {
        break;
      }
    }
    return match;
  }

  private createAvatarAnimations(): void {
    const directions: Array<{ dir: Direction; row: number }> = [
      { dir: 'down', row: 0 },
      { dir: 'left', row: 1 },
      { dir: 'right', row: 2 },
      { dir: 'up', row: 3 },
    ];

    for (const avatarKey of Object.keys(AVATAR_SPECS)) {
      for (const { dir, row } of directions) {
        const animKey = `${avatarKey}_walk_${dir}`;
        if (this.anims.exists(animKey)) continue;

        const start = row * 4;
        this.anims.create({
          key: animKey,
          frames: this.anims.generateFrameNumbers(avatarKey, {
            start,
            end: start + 3,
          }),
          frameRate: 8,
          repeat: -1,
        });
      }
    }
  }

  private configureAvatarSprite(
    sprite: Phaser.GameObjects.Sprite,
    avatarKey: string,
    isLocal: boolean
  ): void {
    const spec = AVATAR_SPECS[avatarKey] || AVATAR_SPECS.avatar_1;
    const scale = PLAYER_DISPLAY_SIZE / spec.frameSize;
    sprite.setScale(scale);

    if (isLocal && sprite.body instanceof Phaser.Physics.Arcade.Body) {
      const bodyW = spec.frameSize * 0.45;
      const bodyH = spec.frameSize * 0.25;
      sprite.body.setSize(bodyW, bodyH);
      sprite.body.setOffset((spec.frameSize - bodyW) / 2, spec.frameSize - bodyH - 2);
    }
  }

  private createNameLabel(x: number, y: number, name: string): Phaser.GameObjects.Text {
    const label = this.add.text(x, y - 24, name, {
      fontFamily: 'ui-sans-serif, system-ui, sans-serif',
      fontSize: '10px',
      fontStyle: 'bold',
      color: '#ffffff',
      backgroundColor: '#0f172acc',
      padding: { x: 5, y: 2 },
    });
    label.setOrigin(0.5, 1);
    label.setResolution(2);
    label.setDepth(y + 1);
    return label;
  }

  private syncLabelPosition(
    label: Phaser.GameObjects.Text,
    sprite: Phaser.GameObjects.Sprite
  ): void {
    label.setPosition(sprite.x, sprite.y - PLAYER_DISPLAY_SIZE * 0.55);
    label.setDepth(sprite.y + 1);
  }

  private playIdle(
    sprite: Phaser.GameObjects.Sprite,
    avatarKey: string,
    direction: Direction
  ): void {
    if (sprite.anims.isPlaying) {
      sprite.anims.stop();
    }
    const frame = this.idleFrameFor(direction);
    if (sprite.frame?.name !== String(frame)) {
      sprite.setFrame(frame);
    }
    if (sprite.texture.key !== avatarKey) {
      sprite.setTexture(avatarKey, frame);
    }
  }

  private idleFrameFor(direction: Direction): number {
    switch (direction) {
      case 'down':
        return 0;
      case 'left':
        return 4;
      case 'right':
        return 8;
      case 'up':
        return 12;
    }
  }

  private resolveAvatarKey(avatarId?: string): string {
    if (avatarId && avatarId in AVATAR_SPECS) {
      return avatarId;
    }
    return 'avatar_1';
  }
}
