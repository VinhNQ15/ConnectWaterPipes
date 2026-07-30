// ============================================================================
// Nối Dòng Chảy Sáng Tạo — IRIS 15 Năm
// TypeScript source. Compile with `tsc` (see tsconfig.json) and inline the
// output into the game's <script> tag, or bundle it however your build
// pipeline prefers (Vite/webpack/esbuild all accept this file as-is).
// ============================================================================

type Direction = 'up' | 'right' | 'down' | 'left';
type Shape = 'straight' | 'corner' | 'tjunc';
type NodeKey = 'START' | 'END' | `cell:${number}`;

interface Point {
  x: number;
  y: number;
}

interface CellDef {
  row: number;
  col: number;
  shape: Shape;
}

interface CellState {
  steps: number; // 0-3, number of 90° clockwise rotations applied
}

interface FlowState {
  /** every real-network cell currently connected back to the start plug */
  reachedCellIdxs: Set<number>;
  /** full START..END node path, or null if not solved yet */
  route: NodeKey[] | null;
}

interface RenderOpts {
  id?: string;
  onClick?: () => void;
  solved?: boolean;
}

(function () {
  const SVGNS = 'http://www.w3.org/2000/svg';

  function mustGet<T extends Element>(id: string): T {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Missing required element #${id}`);
    return el as unknown as T;
  }

  const board = mustGet<SVGSVGElement>('board');

  const gridOriginX = 110, gridOriginY = 70, cellSize = 100;
  const GRID_ROWS = 5, GRID_COLS = 8;

  const DIRS: Direction[] = ['up', 'right', 'down', 'left']; // clockwise order
  const DIR_VEC: Record<Direction, Point> = {
    up: { x: 0, y: -1 },
    right: { x: 1, y: 0 },
    down: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
  };
  const OPPOSITE: Record<Direction, Direction> = {
    up: 'down', down: 'up', left: 'right', right: 'left',
  };

  // shape -> openings at rotation step 0 (rotating shifts every direction the same amount)
  const SHAPES: Record<Shape, Direction[]> = {
    straight: ['up', 'down'],
    corner: ['up', 'right'],
    tjunc: ['up', 'right', 'down'],
  };
  const DECOY_SHAPES: Shape[] = ['straight', 'corner', 'tjunc'];

  // Two fully independent, winding routes — they never share a cell.
  // Route A zigzags through rows 0-1, Route B mirrors it through rows 3-4.
  // Row 2 is left as a plain decoy divider between them.
  const BRANCH_ROWS: [number, number] = [1, 3]; // row at which each branch touches col 0 / col (GRID_COLS-1)

  const cellDefs: CellDef[] = [
    // Route A (upper): (1,0) -> ... -> (1,7)
    { row: 1, col: 0, shape: 'straight' },
    { row: 1, col: 1, shape: 'corner' },
    { row: 0, col: 1, shape: 'corner' },
    { row: 0, col: 2, shape: 'corner' },
    { row: 1, col: 2, shape: 'corner' },
    { row: 1, col: 3, shape: 'corner' },
    { row: 0, col: 3, shape: 'corner' },
    { row: 0, col: 4, shape: 'corner' },
    { row: 1, col: 4, shape: 'corner' },
    { row: 1, col: 5, shape: 'corner' },
    { row: 0, col: 5, shape: 'corner' },
    { row: 0, col: 6, shape: 'corner' },
    { row: 1, col: 6, shape: 'corner' },
    { row: 1, col: 7, shape: 'straight' },
    // Route B (lower): (3,0) -> ... -> (3,7)
    { row: 3, col: 0, shape: 'straight' },
    { row: 3, col: 1, shape: 'corner' },
    { row: 4, col: 1, shape: 'corner' },
    { row: 4, col: 2, shape: 'corner' },
    { row: 3, col: 2, shape: 'corner' },
    { row: 3, col: 3, shape: 'corner' },
    { row: 4, col: 3, shape: 'corner' },
    { row: 4, col: 4, shape: 'corner' },
    { row: 3, col: 4, shape: 'corner' },
    { row: 3, col: 5, shape: 'corner' },
    { row: 4, col: 5, shape: 'corner' },
    { row: 4, col: 6, shape: 'corner' },
    { row: 3, col: 6, shape: 'corner' },
    { row: 3, col: 7, shape: 'straight' },
  ];

  const cellIndexByKey: Record<string, number> = {};
  cellDefs.forEach((c, i) => { cellIndexByKey[`${c.row},${c.col}`] = i; });

  // The exact intended coordinate order of each branch — used only to power
  // the hint feature (the win-check itself stays purely BFS/connectivity based).
  const ROUTE_SEQUENCES: [number, number][][] = [
    [[1, 0], [1, 1], [0, 1], [0, 2], [1, 2], [1, 3], [0, 3], [0, 4], [1, 4], [1, 5], [0, 5], [0, 6], [1, 6], [1, 7]],
    [[3, 0], [3, 1], [4, 1], [4, 2], [3, 2], [3, 3], [4, 3], [4, 4], [3, 4], [3, 5], [4, 5], [4, 6], [3, 6], [3, 7]],
  ];
  const BRANCH_CELL_IDXS: number[][] = ROUTE_SEQUENCES.map(seq =>
    seq.map(([r, c]) => cellIndexByKey[`${r},${c}`])
  );

  const hintTargetDirs: Record<number, [Direction, Direction]> = {};
  ROUTE_SEQUENCES.forEach(seq => {
    seq.forEach(([r, c], i) => {
      const idx = cellIndexByKey[`${r},${c}`];
      let entryDir: Direction;
      let exitDir: Direction;

      if (i === 0) {
        entryDir = 'left';
      } else {
        const [pr, pc] = seq[i - 1];
        const dr = r - pr, dc = c - pc;
        entryDir = dr === -1 ? 'down' : dr === 1 ? 'up' : dc === -1 ? 'right' : 'left';
      }

      if (i === seq.length - 1) {
        exitDir = 'right';
      } else {
        const [nr, nc] = seq[i + 1];
        const dr = nr - r, dc = nc - c;
        exitDir = dr === -1 ? 'up' : dr === 1 ? 'down' : dc === -1 ? 'left' : 'right';
      }

      hintTargetDirs[idx] = [entryDir, exitDir];
    });
  });

  // Every other cell on the board also gets a pipe — these decoys rotate just
  // like real pieces but are never part of the connectivity graph, so no
  // matter how they're rotated they can't actually be joined into a solution.
  const decoyDefs: CellDef[] = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      if (cellIndexByKey[`${r},${c}`] === undefined) {
        decoyDefs.push({
          row: r,
          col: c,
          shape: DECOY_SHAPES[Math.floor(Math.random() * DECOY_SHAPES.length)],
        });
      }
    }
  }

  function cellCenter(row: number, col: number): Point {
    return { x: gridOriginX + col * cellSize + cellSize / 2, y: gridOriginY + row * cellSize + cellSize / 2 };
  }
  function pointOnEdge(row: number, col: number, dir: Direction): Point {
    const c = cellCenter(row, col);
    const v = DIR_VEC[dir];
    return { x: c.x + v.x * cellSize / 2, y: c.y + v.y * cellSize / 2 };
  }
  function rotateDir(dir: Direction, steps: number): Direction {
    const i = DIRS.indexOf(dir);
    return DIRS[(i + steps + 8) % 4];
  }
  function openingsFor(shape: Shape, steps: number): Set<Direction> {
    return new Set(SHAPES[shape].map(d => rotateDir(d, steps)));
  }
  function currentOpenings(idx: number): Set<Direction> {
    return openingsFor(cellDefs[idx].shape, cellStates[idx].steps);
  }
  function isStraightThrough(openings: Set<Direction>): boolean {
    const arr = [...openings];
    return arr.length === 2 && OPPOSITE[arr[0]] === arr[1];
  }
  function stepsForTarget(shape: Shape, targetDirs: readonly Direction[]): number {
    const target = new Set(targetDirs);
    for (let s = 0; s < 4; s++) {
      const rotated = new Set(SHAPES[shape].map(d => rotateDir(d, s)));
      if (rotated.size === target.size && [...rotated].every(d => target.has(d))) return s;
    }
    return 0;
  }
  function isCellHintSolved(idx: number): boolean {
    const target = new Set(hintTargetDirs[idx]);
    const rotated = currentOpenings(idx);
    if (rotated.size !== target.size) return false;
    for (const d of rotated) if (!target.has(d)) return false;
    return true;
  }

  // ---------------------------------------------------------------------
  // Game state
  // ---------------------------------------------------------------------
  let cellStates: CellState[] = [];   // real network cells (indices match cellDefs)
  let decoyStates: CellState[] = [];  // decorative cells, never affect the win check
  let solved = false;
  let timeLeft = 120;
  const TOTAL_TIME = 120;
  const MAX_HINTS = 6;
  const HINT_TIME_COST = 10;
  let hintsRemaining = MAX_HINTS;
  let timerInterval: ReturnType<typeof setInterval> | null = null;

  function randomizedState(): CellState[] {
    return cellDefs.map(() => ({ steps: Math.floor(Math.random() * 4) }));
  }
  function randomizedDecoyState(): CellState[] {
    return decoyDefs.map(() => ({ steps: Math.floor(Math.random() * 4) }));
  }

  function initState(): void {
    let tries = 0;
    do {
      cellStates = randomizedState();
      tries++;
    } while (findRoute() && tries < 200);
    decoyStates = randomizedDecoyState();
    hintsRemaining = MAX_HINTS;
    solved = false;
  }

  // BFS from the start plug through the network. Returns every cell currently
  // reachable from the start (so water can visibly flow as far as the player
  // has actually connected it), plus the full start->end route if solved.
  function computeFlowState(): FlowState {
    const ENTRY_COL = 0, EXIT_COL = GRID_COLS - 1;
    const entryIdxs: number[] = [], exitIdxs: number[] = [];
    cellDefs.forEach((c, i) => {
      if (c.col === ENTRY_COL) entryIdxs.push(i);
      if (c.col === EXIT_COL) exitIdxs.push(i);
    });

    function neighborsOf(key: NodeKey): NodeKey[] {
      if (key === 'START') {
        return entryIdxs
          .filter(i => currentOpenings(i).has('left'))
          .map((i): NodeKey => `cell:${i}`);
      }
      if (key === 'END') return [];

      const idx = parseInt(key.slice(5), 10);
      const cell = cellDefs[idx];
      const opens = currentOpenings(idx);
      const result: NodeKey[] = [];

      opens.forEach(dir => {
        const vec = DIR_VEC[dir];
        const nkey = `${cell.row + vec.y},${cell.col + vec.x}`;
        const nidx = cellIndexByKey[nkey];
        if (nidx !== undefined && currentOpenings(nidx).has(OPPOSITE[dir])) {
          result.push(`cell:${nidx}`);
        }
      });
      if (exitIdxs.includes(idx) && opens.has('right')) result.push('END');
      return result;
    }

    const visited = new Set<NodeKey>(['START']);
    const parent: Partial<Record<NodeKey, NodeKey>> = {};
    const queue: NodeKey[] = ['START'];

    while (queue.length) {
      const cur = queue.shift() as NodeKey;
      if (cur === 'END') continue; // terminal node, nothing to expand
      neighborsOf(cur).forEach(nb => {
        if (!visited.has(nb)) { visited.add(nb); parent[nb] = cur; queue.push(nb); }
      });
    }

    const reachedCellIdxs = new Set<number>(
      [...visited]
        .filter((k): k is `cell:${number}` => k.startsWith('cell:'))
        .map(k => parseInt(k.slice(5), 10))
    );

    let route: NodeKey[] | null = null;
    if (visited.has('END')) {
      route = [];
      let k: NodeKey | undefined = 'END';
      while (k !== undefined) { route.unshift(k); k = parent[k]; }
    }

    return { reachedCellIdxs, route };
  }

  function findRoute(): NodeKey[] | null {
    return computeFlowState().route;
  }

  // ---------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------
  function svgEl<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
    return document.createElementNS(SVGNS, tag) as SVGElementTagNameMap[K];
  }

  function drawDefs(): void {
    const defs = svgEl('defs');
    defs.innerHTML = `
      <linearGradient id="steelGrad" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="36" spreadMethod="repeat">
        <stop offset="0%" stop-color="#8a97a8"/>
        <stop offset="18%" stop-color="#4b5568"/>
        <stop offset="42%" stop-color="#c9d3e0"/>
        <stop offset="58%" stop-color="#8a97a8"/>
        <stop offset="82%" stop-color="#3d4759"/>
        <stop offset="100%" stop-color="#6b7688"/>
      </linearGradient>
      <linearGradient id="waterGrad" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="30" spreadMethod="repeat">
        <stop offset="0%" stop-color="#8ff2df"/>
        <stop offset="50%" stop-color="#22C7A9"/>
        <stop offset="100%" stop-color="#2E6BE6"/>
      </linearGradient>
      <radialGradient id="flangeGrad" cx="35%" cy="30%" r="75%">
        <stop offset="0%" stop-color="#c9d3e0"/>
        <stop offset="55%" stop-color="#7c8798"/>
        <stop offset="100%" stop-color="#404b5e"/>
      </radialGradient>
    `;
    board.appendChild(defs);
  }

  function addBolts(g: SVGGElement, cx: number, cy: number, r: number): void {
    for (let a = 0; a < 360; a += 90) {
      const rad = a * Math.PI / 180;
      const bx = cx + Math.cos(rad) * r;
      const by = cy + Math.sin(rad) * r;
      const bolt = svgEl('circle');
      bolt.setAttribute('cx', String(bx));
      bolt.setAttribute('cy', String(by));
      bolt.setAttribute('r', '2.4');
      bolt.setAttribute('class', 'bolt');
      g.appendChild(bolt);
    }
  }

  function renderPipeCell(row: number, col: number, shape: Shape, steps: number, opts: RenderOpts): SVGGElement {
    const c = cellCenter(row, col);
    const openings = [...openingsFor(shape, steps)];
    const g = svgEl('g');
    g.setAttribute('class', 'pipe-slot' + (opts.solved ? ' solved' : ''));
    if (opts.id) g.setAttribute('id', opts.id);

    openings.forEach(dir => {
      const v = DIR_VEC[dir];
      const p = { x: c.x + v.x * cellSize / 2, y: c.y + v.y * cellSize / 2 };
      const d = `M ${c.x} ${c.y} L ${p.x} ${p.y}`;

      const rim = svgEl('path');
      rim.setAttribute('d', d);
      rim.setAttribute('class', 'tube-rim');
      g.appendChild(rim);

      const outer = svgEl('path');
      outer.setAttribute('d', d);
      outer.setAttribute('class', 'tube-outer');
      g.appendChild(outer);

      const inner = svgEl('path');
      inner.setAttribute('d', d);
      inner.setAttribute('class', 'tube-inner');
      g.appendChild(inner);
    });

    if (!isStraightThrough(new Set(openings))) {
      const flange = svgEl('circle');
      flange.setAttribute('cx', String(c.x));
      flange.setAttribute('cy', String(c.y));
      flange.setAttribute('r', '15');
      flange.setAttribute('class', 'flange');
      g.appendChild(flange);
      addBolts(g, c.x, c.y, 11);
    }

    // invisible hit area covering the whole cell square
    const hit = svgEl('rect');
    hit.setAttribute('x', String(gridOriginX + col * cellSize));
    hit.setAttribute('y', String(gridOriginY + row * cellSize));
    hit.setAttribute('width', String(cellSize));
    hit.setAttribute('height', String(cellSize));
    hit.setAttribute('fill', 'transparent');
    g.appendChild(hit);

    if (opts.onClick) g.addEventListener('click', opts.onClick);
    board.appendChild(g);
    return g;
  }

  function drawBoard(): FlowState {
    board.innerHTML = '';
    drawDefs();

    const flow = computeFlowState();
    const startLit = BRANCH_CELL_IDXS.map(idxs => flow.reachedCellIdxs.has(idxs[0]));
    const endLit = BRANCH_CELL_IDXS.map(idxs => {
      if (!flow.route) return false;
      const lastCellKey = flow.route[flow.route.length - 2];
      return idxs.includes(parseInt(lastCellKey.slice(5), 10));
    });

    // decoy pipes on every cell that isn't part of the real network —
    // rendered identically to real pipes so they can't be told apart by look
    decoyDefs.forEach((cell, idx) => {
      renderPipeCell(cell.row, cell.col, cell.shape, decoyStates[idx].steps, {
        id: `decoy-${idx}`,
        onClick: () => onDecoyClick(idx),
      });
    });

    // start / end plugs — one valve each, forking out to both independent
    // branches; each fork lights up the moment water actually reaches it
    drawForkedPlug('KHỦNG HOẢNG', 'start', startLit);
    drawForkedPlug('GIẢI PHÁP', 'end', endLit);

    // the real, solvable network cells — lit as far as they're connected
    // back to the start, even if the route doesn't reach the end yet
    cellDefs.forEach((cell, idx) => {
      renderPipeCell(cell.row, cell.col, cell.shape, cellStates[idx].steps, {
        id: `cell-${idx}`,
        onClick: () => onCellClick(idx),
        solved: flow.reachedCellIdxs.has(idx),
      });
    });

    return flow;
  }

  function drawForkedPlug(label: string, kind: 'start' | 'end', litArray: boolean[]): void {
    const dir: Direction = kind === 'start' ? 'left' : 'right';
    const col = kind === 'start' ? 0 : GRID_COLS - 1;
    const entryPts = BRANCH_ROWS.map(r => pointOnEdge(r, col, dir));
    const valve: Point = {
      x: kind === 'start' ? entryPts[0].x - 90 : entryPts[0].x + 90,
      y: (entryPts[0].y + entryPts[1].y) / 2,
    };

    const g = svgEl('g');

    entryPts.forEach((p, i) => {
      const d = `M ${valve.x} ${valve.y} L ${p.x} ${p.y}`;

      const rim = svgEl('path');
      rim.setAttribute('d', d);
      rim.setAttribute('class', 'tube-rim');
      g.appendChild(rim);

      const outer = svgEl('path');
      outer.setAttribute('d', d);
      outer.setAttribute('class', 'tube-outer');
      g.appendChild(outer);

      const inner = svgEl('path');
      inner.setAttribute('d', d);
      inner.setAttribute('class', 'tube-inner' + (litArray[i] ? ' fork-lit' : ''));
      inner.setAttribute('id', `${kind}Fork${i}Inner`);
      g.appendChild(inner);
    });

    const flange = svgEl('circle');
    flange.setAttribute('cx', String(valve.x));
    flange.setAttribute('cy', String(valve.y));
    flange.setAttribute('r', '20');
    flange.setAttribute('class', 'flange');
    g.appendChild(flange);
    addBolts(g, valve.x, valve.y, 15);

    const face = svgEl('circle');
    face.setAttribute('cx', String(valve.x));
    face.setAttribute('cy', String(valve.y));
    face.setAttribute('r', '9');
    face.setAttribute('class', 'node-plug-face');
    face.setAttribute('id', kind === 'start' ? 'startLabelFace' : 'endLabelFace');
    g.appendChild(face);

    const text = svgEl('text');
    text.setAttribute('x', String(valve.x));
    text.setAttribute('y', String(valve.y - 34));
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('class', 'node-label');
    text.setAttribute('id', kind === 'start' ? 'startLabel' : 'endLabel');
    text.textContent = label;
    g.appendChild(text);

    board.appendChild(g);
  }

  // ---------------------------------------------------------------------
  // Interaction
  // ---------------------------------------------------------------------
  function onCellClick(idx: number): void {
    if (solved) return;
    cellStates[idx].steps = (cellStates[idx].steps + 1) % 4;
    const flow = drawBoard();
    if (flow.route) onWin(flow.route);
  }

  function onDecoyClick(idx: number): void {
    if (solved) return;
    decoyStates[idx].steps = (decoyStates[idx].steps + 1) % 4;
    drawBoard();
  }

  function updateHintUI(): void {
    mustGet<HTMLSpanElement>('hintCount').textContent = String(hintsRemaining);
    mustGet<HTMLButtonElement>('hintBtn').disabled = hintsRemaining <= 0 || solved;
  }

  function giveHint(): void {
    if (solved || hintsRemaining <= 0) return;

    const progress = BRANCH_CELL_IDXS.map(idxs => idxs.filter(isCellHintSolved).length);
    const branch = progress[0] >= progress[1] ? 0 : 1;
    const idxs = BRANCH_CELL_IDXS[branch];
    const targetIdx = idxs.find(idx => !isCellHintSolved(idx));
    if (targetIdx === undefined) return; // that branch is already fully correct

    cellStates[targetIdx].steps = stepsForTarget(cellDefs[targetIdx].shape, hintTargetDirs[targetIdx]);
    hintsRemaining--;
    timeLeft = Math.max(0, timeLeft - HINT_TIME_COST);
    updateTimerUI();

    drawBoard();
    const el = document.getElementById(`cell-${targetIdx}`);
    if (el) {
      el.classList.add('hint-flash');
      setTimeout(() => el.classList.remove('hint-flash'), 900);
    }
    updateHintUI();

    const flow = computeFlowState();
    if (flow.route) {
      onWin(flow.route);
    } else if (timeLeft <= 0) {
      onTimeUp();
    }
  }

  function onWin(route: NodeKey[]): void {
    solved = true;
    if (timerInterval !== null) clearInterval(timerInterval);
    updateHintUI();

    mustGet('startLabelFace').classList.add('solved');
    mustGet('endLabelFace').classList.add('solved');
    mustGet('startLabel').classList.add('solved');
    mustGet('endLabel').classList.add('solved');

    const statusMsg = mustGet<HTMLDivElement>('statusMsg');
    statusMsg.textContent = 'Luồng chảy đã được khơi thông!';
    statusMsg.className = 'msg success';

    animateSpark(route, () => {
      showOverlay(
        'success',
        '🎉 Chúc mừng IRIS tròn 15 tuổi! Trong khủng hoảng, tư duy Sáng tạo giúp chúng ta linh hoạt xoay chuyển tình thế, kết nối nguồn lực để khơi thông bế tắc — đúng như hành trình 15 năm "Chung một nhịp đập, Chia sẻ thành công" của IRIS.'
      );
      launchConfetti();
    });
  }

  function animateSpark(route: NodeKey[], onDone: () => void): void {
    const firstIdx = parseInt(route[1].slice(5), 10);
    const lastIdx = parseInt(route[route.length - 2].slice(5), 10);
    const startRow = cellDefs[firstIdx].row;
    const endRow = cellDefs[lastIdx].row;
    void startRow; void endRow; // kept for readability/future use

    const startEntries = BRANCH_ROWS.map(r => pointOnEdge(r, 0, 'left'));
    const startValve: Point = { x: startEntries[0].x - 90, y: (startEntries[0].y + startEntries[1].y) / 2 };
    const endEntries = BRANCH_ROWS.map(r => pointOnEdge(r, GRID_COLS - 1, 'right'));
    const endValve: Point = { x: endEntries[0].x + 90, y: (endEntries[0].y + endEntries[1].y) / 2 };

    const waypoints: Point[] = route.map((key): Point => {
      if (key === 'START') return startValve;
      if (key === 'END') return endValve;
      const idx = parseInt(key.slice(5), 10);
      const cell = cellDefs[idx];
      return cellCenter(cell.row, cell.col);
    });

    const spark = svgEl('circle');
    spark.setAttribute('r', '8');
    spark.setAttribute('fill', 'var(--flow-cyan, #2FE0FF)');
    spark.setAttribute('class', 'spark');
    board.appendChild(spark);

    const segDur = 160; // ms per segment
    let seg = 0;
    function step(): void {
      if (seg >= waypoints.length - 1) {
        onDone();
        return;
      }
      const p1 = waypoints[seg], p2 = waypoints[seg + 1];
      const start = performance.now();
      function frame(now: number): void {
        const t = Math.min(1, (now - start) / segDur);
        spark.setAttribute('cx', String(p1.x + (p2.x - p1.x) * t));
        spark.setAttribute('cy', String(p1.y + (p2.y - p1.y) * t));
        if (t < 1) requestAnimationFrame(frame);
        else { seg++; step(); }
      }
      requestAnimationFrame(frame);
    }
    step();
  }

  function launchConfetti(): void {
    const layer = mustGet<HTMLDivElement>('confettiLayer');
    layer.innerHTML = '';
    const colors = ['#22C7A9', '#2E6BE6', '#FFD166', '#EAF1FB', '#2FE0FF'];
    const count = 90;
    for (let i = 0; i < count; i++) {
      const el = document.createElement('div');
      el.className = 'confetti-piece';
      const size = 6 + Math.random() * 6;
      const duration = 2.4 + Math.random() * 1.8;
      const delay = Math.random() * 0.6;
      el.style.left = `${Math.random() * 100}vw`;
      el.style.width = `${size}px`;
      el.style.height = `${size * 1.6}px`;
      el.style.background = colors[Math.floor(Math.random() * colors.length)];
      el.style.animationDuration = `${duration}s`;
      el.style.animationDelay = `${delay}s`;
      el.style.transform = `rotate(${Math.random() * 360}deg)`;
      layer.appendChild(el);
    }
    setTimeout(() => { layer.innerHTML = ''; }, 4500);
  }

  function showOverlay(kind: 'success' | 'fail', message: string): void {
    const overlay = mustGet<HTMLDivElement>('overlay');
    const title = mustGet<HTMLDivElement>('overlayTitle');
    const msg = mustGet<HTMLDivElement>('overlayMsg');
    if (kind === 'success') {
      title.textContent = 'Khơi thông thành công!';
      title.className = 'overlay-title success';
    } else {
      title.textContent = 'Hết giờ — bế tắc vẫn còn';
      title.className = 'overlay-title fail';
    }
    msg.textContent = message;
    overlay.classList.add('show');
  }
  function hideOverlay(): void {
    mustGet('overlay').classList.remove('show');
  }

  function onTimeUp(): void {
    solved = true;
    if (timerInterval !== null) clearInterval(timerInterval);
    updateHintUI();
    const statusMsg = mustGet<HTMLDivElement>('statusMsg');
    statusMsg.textContent = 'Hết thời gian — hãy thử lại.';
    statusMsg.className = 'msg fail';
    showOverlay('fail', 'Đôi khi bế tắc cần thêm một góc nhìn mới. Hãy thử lại và xoay chuyển nhanh hơn.');
  }

  function startTimer(): void {
    timeLeft = TOTAL_TIME;
    updateTimerUI();
    timerInterval = setInterval(() => {
      timeLeft--;
      updateTimerUI();
      if (timeLeft <= 0) {
        timeLeft = 0;
        updateTimerUI();
        onTimeUp();
      }
    }, 1000);
  }

  function updateTimerUI(): void {
    mustGet<HTMLDivElement>('timerNum').textContent = String(timeLeft);
    const bar = mustGet<SVGCircleElement>('timerBar');
    const frac = timeLeft / TOTAL_TIME;
    const circumference = 150.8;
    bar.style.strokeDashoffset = String(circumference * (1 - frac));
    bar.style.stroke = frac < 0.25 ? '#FF6B6B' : 'var(--warn-amber)';
  }

  function resetGame(): void {
    initState();
    drawBoard();
    hideOverlay();
    const statusMsg = mustGet<HTMLDivElement>('statusMsg');
    statusMsg.textContent = 'Nhấn vào từng đoạn ống để xoay 90°.';
    statusMsg.className = 'msg';
    mustGet('startLabel').classList.remove('solved');
    mustGet('endLabel').classList.remove('solved');
    mustGet('startLabelFace').classList.remove('solved');
    mustGet('endLabelFace').classList.remove('solved');
    updateHintUI();
    startTimer();
  }

  mustGet<HTMLButtonElement>('retryBtn').addEventListener('click', resetGame);
  mustGet<HTMLButtonElement>('hintBtn').addEventListener('click', giveHint);

  // init
  initState();
  drawBoard();
  updateHintUI();
  startTimer();
})();
