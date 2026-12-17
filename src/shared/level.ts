// Original course, similar in spirit to a classic 1-1: gentle intro,
// prize blocks, pipes of increasing height, gaps, staircases, flagpole.
// Layout is original, not a copy of any Nintendo course.
export const TILE = 16;
export const LEVEL_H = 15; // tiles; ground occupies bottom 2 rows
export const GROUND_Y = 13;

export type EnemyType = "walker" | "turtle" | "beetle" | "hammer" | "flyer";
export interface Spawn { x: number; y: number; type: EnemyType }
export interface BlockInfo { content: "coin" | "power" | "star" | "multi" }

const W = 216;
const grid: string[][] = Array.from({ length: LEVEL_H }, () => Array(W).fill("."));
const spawns: Spawn[] = [];
const blocks: Record<string, BlockInfo> = {};

function set(x: number, y: number, c: string) { if (x >= 0 && x < W && y >= 0 && y < LEVEL_H) grid[y][x] = c; }
function ground(x0: number, x1: number) { for (let x = x0; x <= x1; x++) { set(x, 13, "#"); set(x, 14, "#"); } }
function pipe(x: number, h: number) {
  for (let i = 0; i < h; i++) { set(x, 12 - i, i === h - 1 ? "[" : "|"); set(x + 1, 12 - i, i === h - 1 ? "]" : "}"); }
}
function blockRow(x: number, y: number, pattern: string, contents: (BlockInfo["content"] | null)[]) {
  [...pattern].forEach((c, i) => {
    set(x + i, y, c);
    const content = contents[i];
    if (content) blocks[`${x + i},${y}`] = { content };
  });
}
function stairs(x: number, h: number, dir: 1 | -1) {
  for (let i = 0; i < h; i++) {
    const colH = dir === 1 ? i + 1 : h - i;
    for (let j = 0; j < colH; j++) set(x + i, 12 - j, "S");
  }
}
function coins(x: number, y: number, n: number) { for (let i = 0; i < n; i++) set(x + i, y, "o"); }
function enemy(x: number, type: EnemyType, y = 12) { spawns.push({ x, y, type }); }

// --- course construction (x in tiles) ---
ground(0, 68);
blockRow(14, 9, "?", ["power"]);
blockRow(18, 9, "B?B?B", [null, "power", null, "coin", null]);
blockRow(20, 5, "?", ["coin"]);
enemy(22, "walker"); enemy(34, "walker"); enemy(40, "walker");
pipe(27, 2); pipe(33, 3); pipe(40, 3); pipe(47, 3);
coins(30, 8, 3);
set(44, 12, "S");
blockRow(53, 9, "?", ["coin"]);
blockRow(57, 9, "B?B", [null, "power", null]);
blockRow(58, 5, "?", ["multi"]);
enemy(55, "turtle"); enemy(63, "walker"); enemy(65, "walker");
// gap 69-71
ground(72, 110);
blockRow(75, 9, "B?B?B", [null, "coin", null, "star", null]);
blockRow(82, 5, "BBBB", [null, null, null, null]);
coins(83, 3, 3);
enemy(79, "beetle"); enemy(88, "walker"); enemy(90, "turtle");
pipe(93, 3);
stairs(97, 4, 1); stairs(101, 4, -1);
enemy(108, "hammer");
// gap 111-114 (4 wide, run jump)
ground(115, 150);
coins(116, 7, 5);
blockRow(122, 9, "?", ["power"]);
blockRow(126, 9, "B?B", [null, "coin", null]);
enemy(120, "walker"); enemy(124, "flyer", 6); enemy(130, "turtle"); enemy(133, "walker"); enemy(136, "walker");
pipe(139, 2); pipe(144, 3);
blockRow(147, 5, "?B?", ["coin", null, "coin"]);
// gap 151-153
ground(154, 215);
enemy(158, "beetle"); enemy(162, "hammer"); enemy(168, "walker"); enemy(170, "walker");
blockRow(165, 9, "?", ["power"]);
stairs(174, 5, 1); stairs(179, 5, -1);
coins(188, 8, 4);
enemy(190, "turtle"); enemy(196, "flyer", 6);
stairs(200, 8, 1);
// flagpole at x=210, depot after
for (let y = 3; y <= 12; y++) set(210, y, "F");
set(210, 2, "f");
set(213, 12, "D"); set(214, 12, "D"); set(213, 11, "D"); set(214, 11, "D"); set(213, 10, "D");

export const LEVEL_ROWS: string[] = grid.map((r) => r.join(""));
export const LEVEL_W = W;
export const SPAWNS = spawns;
export const BLOCKS = blocks;
export const FLAG_X = 210;
export const START_X = 2;

export function tileAt(tx: number, ty: number): string {
  if (tx < 0) return "#";
  if (tx >= LEVEL_W || ty < 0 || ty >= LEVEL_H) return ".";
  return LEVEL_ROWS[ty][tx];
}
export function isSolid(c: string): boolean {
  return "#BS[]|}".includes(c) || c === "?" || c === "U" || c === "D";
}
