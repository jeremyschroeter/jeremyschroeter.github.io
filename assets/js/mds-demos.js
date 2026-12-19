/*
 * Interactive demos for posts/mds.html
 *   #mds-demo     — classical MDS: reconstruct a 2D layout from its distance matrix
 *   #isomap-demo  — Swiss roll: classical MDS vs. Isomap with an adjustable k-NN graph
 * Requires d3 v7.
 */
(function () {
    'use strict';

    const BLUE = '#457b9d', RED = '#e63946', TEAL = '#2a9d8f', NAVY = '#1d3557', GRAY = '#bbb';

    // ------------------------------------------------------------------
    // Random numbers
    // ------------------------------------------------------------------
    function mulberry32(a) {
        return function () {
            let t = (a += 0x6D2B79F5);
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    function makeRandn(rand) {
        return function () {
            let u = 0, v = 0;
            while (u === 0) u = rand();
            while (v === 0) v = rand();
            return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
        };
    }

    // ------------------------------------------------------------------
    // Linear algebra (matrices are flat row-major Float64Arrays)
    // ------------------------------------------------------------------
    function dot(a, b) {
        let s = 0;
        for (let i = 0; i < a.length; i++) s += a[i] * b[i];
        return s;
    }

    function matVec(B, n, x, out) {
        for (let i = 0; i < n; i++) {
            let s = 0;
            const off = i * n;
            for (let j = 0; j < n; j++) s += B[off + j] * x[j];
            out[i] = s;
        }
        return out;
    }

    // Full eigendecomposition of a small symmetric matrix (cyclic Jacobi).
    // Returns eigenvalues sorted in decreasing order with matching eigenvectors.
    function jacobiEigen(Ain, n) {
        const a = Float64Array.from(Ain);
        const v = new Float64Array(n * n);
        for (let i = 0; i < n; i++) v[i * n + i] = 1;
        let scale = 0;
        for (let i = 0; i < n * n; i++) scale += a[i] * a[i];
        if (scale === 0) scale = 1;

        for (let sweep = 0; sweep < 100; sweep++) {
            let off = 0;
            for (let p = 0; p < n; p++)
                for (let q = p + 1; q < n; q++) off += a[p * n + q] * a[p * n + q];
            if (off <= 1e-26 * scale) break;

            for (let p = 0; p < n; p++) {
                for (let q = p + 1; q < n; q++) {
                    const apq = a[p * n + q];
                    if (Math.abs(apq) < 1e-300) continue;
                    const theta = (a[q * n + q] - a[p * n + p]) / (2 * apq);
                    const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
                    const c = 1 / Math.sqrt(t * t + 1), s = t * c;
                    for (let k = 0; k < n; k++) {
                        const akp = a[k * n + p], akq = a[k * n + q];
                        a[k * n + p] = c * akp - s * akq;
                        a[k * n + q] = s * akp + c * akq;
                    }
                    for (let k = 0; k < n; k++) {
                        const apk = a[p * n + k], aqk = a[q * n + k];
                        a[p * n + k] = c * apk - s * aqk;
                        a[q * n + k] = s * apk + c * aqk;
                    }
                    for (let k = 0; k < n; k++) {
                        const vkp = v[k * n + p], vkq = v[k * n + q];
                        v[k * n + p] = c * vkp - s * vkq;
                        v[k * n + q] = s * vkp + c * vkq;
                    }
                }
            }
        }

        const order = d3.range(n).sort((i, j) => a[j * n + j] - a[i * n + i]);
        return {
            values: order.map(i => a[i * n + i]),
            vectors: order.map(j => {
                const col = new Float64Array(n);
                for (let k = 0; k < n; k++) col[k] = v[k * n + j];
                return col;
            })
        };
    }

    // Modified Gram–Schmidt (applied twice). Columns that collapse to ~0
    // (rank-deficient B) are replaced by fresh random directions.
    function orthonormalize(Q, rand) {
        const n = Q[0].length;
        let maxNorm = 0;
        for (const q of Q) maxNorm = Math.max(maxNorm, Math.sqrt(dot(q, q)));
        if (maxNorm === 0) maxNorm = 1;

        for (let a = 0; a < Q.length; a++) {
            const q = Q[a];
            for (let attempt = 0; attempt < 4; attempt++) {
                for (let pass = 0; pass < 2; pass++) {
                    for (let b = 0; b < a; b++) {
                        const d = dot(Q[b], q);
                        const qb = Q[b];
                        for (let i = 0; i < n; i++) q[i] -= d * qb[i];
                    }
                }
                const nrm = Math.sqrt(dot(q, q));
                if (nrm > 1e-9 * maxNorm) {
                    for (let i = 0; i < n; i++) q[i] /= nrm;
                    break;
                }
                for (let i = 0; i < n; i++) q[i] = rand() - 0.5;
                maxNorm = 1;
            }
        }
    }

    // Top-m eigenpairs of a large symmetric matrix by subspace iteration
    // with Rayleigh–Ritz extraction. Seeded so results are reproducible.
    function topEigen(B, n, m, seed) {
        const bs = Math.min(n, m + 3);
        const rand = mulberry32(seed);
        let Q = [], Z = [];
        for (let a = 0; a < bs; a++) {
            const q = new Float64Array(n);
            for (let i = 0; i < n; i++) q[i] = rand() - 0.5;
            Q.push(q);
            Z.push(new Float64Array(n));
        }
        orthonormalize(Q, rand);

        const maxIter = 200;
        for (let it = 0; it < maxIter; it++) {
            for (let a = 0; a < bs; a++) matVec(B, n, Q[a], Z[a]);

            if (it % 3 === 2 || it === maxIter - 1) {
                const T = new Float64Array(bs * bs);
                for (let a = 0; a < bs; a++)
                    for (let b = 0; b < bs; b++)
                        T[a * bs + b] = 0.5 * (dot(Q[a], Z[b]) + dot(Q[b], Z[a]));
                const eig = jacobiEigen(T, bs);
                const tol = 1e-6 * Math.max(Math.abs(eig.values[0]), Math.abs(eig.values[bs - 1]), 1e-300);
                let converged = true;
                const values = [], vectors = [];
                for (let k = 0; k < m; k++) {
                    const w = eig.vectors[k];
                    const x = new Float64Array(n), bx = new Float64Array(n);
                    for (let a = 0; a < bs; a++) {
                        const qa = Q[a], za = Z[a], wa = w[a];
                        for (let i = 0; i < n; i++) { x[i] += wa * qa[i]; bx[i] += wa * za[i]; }
                    }
                    const lam = eig.values[k];
                    let r = 0;
                    for (let i = 0; i < n; i++) r += (bx[i] - lam * x[i]) ** 2;
                    if (Math.sqrt(r) > tol) converged = false;
                    values.push(lam);
                    vectors.push(x);
                }
                if (converged || it === maxIter - 1) return { values, vectors };
            }

            const tmp = Q; Q = Z; Z = tmp;
            orthonormalize(Q, rand);
        }
    }

    // B = -1/2 H D^(2) H, where D2 holds *squared* distances.
    function doubleCenter(D2, n) {
        const r = new Float64Array(n);
        let g = 0;
        for (let i = 0; i < n; i++) {
            let s = 0;
            for (let j = 0; j < n; j++) s += D2[i * n + j];
            r[i] = s / n;
            g += r[i];
        }
        g /= n;
        const B = new Float64Array(n * n);
        for (let i = 0; i < n; i++)
            for (let j = 0; j < n; j++)
                B[i * n + j] = -0.5 * (D2[i * n + j] - r[i] - r[j] + g);
        return B;
    }

    // Coordinates Y = V_p Λ_p^{1/2}, padded to 2D.
    function embed(values, vectors, p, n) {
        const Y = [];
        for (let i = 0; i < n; i++) {
            const y = [0, 0];
            for (let k = 0; k < Math.min(p, 2); k++)
                y[k] = Math.sqrt(Math.max(values[k], 0)) * vectors[k][i];
            Y.push(y);
        }
        return Y;
    }

    // Best rotation/reflection (+ translation) taking Y onto X. Both are arrays of [a, b].
    function procrustes(Y, X) {
        const n = Y.length;
        const cy = [d3.mean(Y, d => d[0]), d3.mean(Y, d => d[1])];
        const cx = [d3.mean(X, d => d[0]), d3.mean(X, d => d[1])];
        let m00 = 0, m01 = 0, m10 = 0, m11 = 0;
        for (let i = 0; i < n; i++) {
            const y0 = Y[i][0] - cy[0], y1 = Y[i][1] - cy[1];
            const x0 = X[i][0] - cx[0], x1 = X[i][1] - cx[1];
            m00 += y0 * x0; m01 += y0 * x1; m10 += y1 * x0; m11 += y1 * x1;
        }
        const rotA = m00 + m11, rotB = m10 - m01;
        const refA = m00 - m11, refB = m01 + m10;
        const hr = Math.hypot(rotA, rotB), hf = Math.hypot(refA, refB);
        let R;
        if (hr === 0 && hf === 0) R = [[1, 0], [0, 1]];
        else if (hr >= hf) { const c = rotA / hr, s = rotB / hr; R = [[c, -s], [s, c]]; }
        else { const c = refA / hf, s = refB / hf; R = [[c, s], [s, -c]]; }
        return Y.map(y => {
            const y0 = y[0] - cy[0], y1 = y[1] - cy[1];
            return [y0 * R[0][0] + y1 * R[1][0] + cx[0], y0 * R[0][1] + y1 * R[1][1] + cx[1]];
        });
    }

    // Dijkstra from every vertex with a binary heap. adj[i] = [j0, w0, j1, w1, ...]
    function allPairsShortestPaths(n, adj) {
        const out = new Float64Array(n * n);
        const dist = new Float64Array(n);
        const done = new Uint8Array(n);
        let hk = [], hv = [];
        function push(key, val) {
            let i = hk.length;
            hk.push(key); hv.push(val);
            while (i > 0) {
                const p = (i - 1) >> 1;
                if (hk[p] <= key) break;
                hk[i] = hk[p]; hv[i] = hv[p];
                i = p;
            }
            hk[i] = key; hv[i] = val;
        }
        function pop() {
            const top = hv[0];
            const lastK = hk.pop(), lastV = hv.pop();
            const m = hk.length;
            if (m > 0) {
                let i = 0;
                while (true) {
                    let c = 2 * i + 1;
                    if (c >= m) break;
                    if (c + 1 < m && hk[c + 1] < hk[c]) c++;
                    if (hk[c] >= lastK) break;
                    hk[i] = hk[c]; hv[i] = hv[c];
                    i = c;
                }
                hk[i] = lastK; hv[i] = lastV;
            }
            return top;
        }
        for (let src = 0; src < n; src++) {
            dist.fill(Infinity);
            done.fill(0);
            hk.length = 0; hv.length = 0;
            dist[src] = 0;
            push(0, src);
            while (hk.length) {
                const u = pop();
                if (done[u]) continue;
                done[u] = 1;
                const nb = adj[u], du = dist[u];
                for (let e = 0; e < nb.length; e += 2) {
                    const v = nb[e], nd = du + nb[e + 1];
                    if (nd < dist[v]) { dist[v] = nd; push(nd, v); }
                }
            }
            out.set(dist, src * n);
        }
        // Symmetrize away floating-point asymmetry
        for (let i = 0; i < n; i++)
            for (let j = i + 1; j < n; j++) {
                const m = 0.5 * (out[i * n + j] + out[j * n + i]);
                out[i * n + j] = out[j * n + i] = m;
            }
        return out;
    }

    function makeCanvas(parent, w, h) {
        const dpr = window.devicePixelRatio || 1;
        const canvas = parent.append('canvas')
            .attr('width', Math.round(w * dpr))
            .attr('height', Math.round(h * dpr))
            .style('width', w + 'px')
            .style('height', h + 'px')
            .node();
        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);
        return { canvas, ctx, w, h };
    }

    function scheduler(fn) {
        let pending = false;
        return function () {
            if (pending) return;
            pending = true;
            requestAnimationFrame(() => { pending = false; fn(); });
        };
    }

    function sliderRow(parent, label, min, max, step, value, fmt, onInput) {
        const row = parent.append('div').attr('class', 'slider-row');
        row.append('label').html(label);
        const input = row.append('input')
            .attr('type', 'range').attr('min', min).attr('max', max).attr('step', step)
            .property('value', value);
        const out = row.append('span').attr('class', 'value').text(fmt(value));
        input.on('input', function () {
            const v = +this.value;
            out.text(fmt(v));
            onInput(v);
        });
        return input;
    }

    // ==================================================================
    // Demo 1: classical MDS from a distance matrix (3D points → p dims)
    // ==================================================================
    function initMdsDemo() {
        const root = d3.select('#mds-demo');
        if (root.empty()) return;

        const N = 8;
        const LABELS = 'ABCDEFGH'.split('');
        const size = 210, pad = 14, dom = 6;
        const LIM_XY = 4.2, LIM_Z = 3;
        const sx = d3.scaleLinear().domain([-dom, dom]).range([pad, size - pad]);
        const sy = d3.scaleLinear().domain([-dom, dom]).range([size - pad, pad]);

        // Points live in 3D. The out-of-plane coordinate is zb * spread, so the
        // spread slider flattens or thickens the cloud without losing the layout.
        const layoutRand = mulberry32(7);
        let pts = [];
        function randomize() {
            pts = d3.range(N).map(() => ({
                x: (layoutRand() * 2 - 1) * 3.6,
                y: (layoutRand() * 2 - 1) * 3.6,
                zb: layoutRand() * 2 - 1
            }));
            // Make the depth uncorrelated with x and y and give it a fixed size, so the
            // third eigenvalue reliably shows up and grows with the spread slider.
            const center = f => { const m = d3.mean(pts, f); return pts.map(q => f(q) - m); };
            const xs = center(q => q.x), ys = center(q => q.y);
            let zs = center(q => q.zb);
            const proj = (a, b) => dot(a, b) / dot(b, b);
            const yPerp = ys.map((v, i) => v - proj(ys, xs) * xs[i]);
            zs = zs.map((v, i) => v - proj(zs, xs) * xs[i]);
            zs = zs.map((v, i) => v - proj(zs, yPerp) * yPerp[i]);
            const sd = Math.sqrt(dot(zs, zs) / N) || 1;
            pts.forEach((q, i) => { q.zb = 1.2 * zs[i] / sd; });
        }
        randomize();

        // Fixed symmetric noise pattern, scaled by sigma, so dragging doesn't re-roll it.
        const randn = makeRandn(mulberry32(11));
        const eps = new Float64Array(N * N);
        for (let i = 0; i < N; i++)
            for (let j = i + 1; j < N; j++) eps[i * N + j] = eps[j * N + i] = randn();

        let sigma = 0, spread = 1, p = 2, hover = null;
        let yaw = -0.5, pitch = 0.45;
        let result = null, prevAxes = null;

        const xyz = () => pts.map(q => [q.x, q.y, q.zb * spread]);

        // ---------- layout ----------
        const panels = root.append('div').attr('class', 'demo-panels');

        function panel(title) {
            const div = panels.append('div').attr('class', 'demo-panel');
            div.append('div').attr('class', 'panel-title').html(title);
            return div.append('svg').attr('width', size).attr('height', size);
        }

        const svgO = panel('Original points in 3D <span class="hint">(drag)</span>');
        const svgD = panel('Distance matrix given to MDS');
        const svgR = panel('MDS output in <span class="p-label">2D</span>');

        // 3D view: background rotates, points move within the screen plane.
        const scale3 = (size / 2 - 8) / 7;
        svgO.append('rect').attr('class', 'rotate-bg')
            .attr('width', size).attr('height', size)
            .call(d3.drag().on('drag', event => {
                yaw += event.dx * 0.01;
                pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch + event.dy * 0.01));
                render();
            }));
        const gAxes = svgO.append('g').attr('class', 'axes3d');
        const gPlane = svgO.append('g');
        const gDrop = svgO.append('g');
        const gOLine = svgO.append('g');
        const gOPts = svgO.append('g');

        svgR.append('rect').attr('class', 'frame')
            .attr('x', pad).attr('y', pad).attr('width', size - 2 * pad).attr('height', size - 2 * pad);
        svgR.append('clipPath').attr('id', 'mds-recon-clip')
            .append('rect').attr('x', pad).attr('y', pad).attr('width', size - 2 * pad).attr('height', size - 2 * pad);
        const gR = svgR.append('g').attr('clip-path', 'url(#mds-recon-clip)');
        const gRGhost = gR.append('g');
        const gRLine = gR.append('g');
        const gRPts = gR.append('g');

        // Heatmap
        const hmPad = 16;
        const cell = (size - hmPad - 4) / N;
        const color = d3.scaleSequential(d3.interpolateRgb('#f4f7fa', NAVY));
        const gHM = svgD.append('g').attr('transform', `translate(${hmPad},${hmPad})`);
        svgD.append('g').selectAll('text').data(LABELS).join('text')
            .attr('class', 'hm-label')
            .attr('x', (d, i) => hmPad + (i + 0.5) * cell).attr('y', hmPad - 5)
            .attr('text-anchor', 'middle').text(d => d);
        svgD.append('g').selectAll('text').data(LABELS).join('text')
            .attr('class', 'hm-label')
            .attr('x', hmPad - 5).attr('y', (d, i) => hmPad + (i + 0.5) * cell)
            .attr('text-anchor', 'end').attr('dominant-baseline', 'central').text(d => d);
        const cells = gHM.selectAll('rect')
            .data(d3.range(N * N).map(k => ({ i: Math.floor(k / N), j: k % N })))
            .join('rect')
            .attr('x', d => d.j * cell).attr('y', d => d.i * cell)
            .attr('width', cell - 1).attr('height', cell - 1)
            .on('mouseenter', (event, d) => { hover = d.i === d.j ? null : [d.i, d.j]; render(); })
            .on('mouseleave', () => { hover = null; render(); });

        // Lower row: eigenvalue chart + controls
        const lower = root.append('div').attr('class', 'demo-lower');
        const eigW = 300, eigH = 140, em = { top: 22, right: 10, bottom: 24, left: 40 };
        const eigDiv = lower.append('div').attr('class', 'demo-panel');
        eigDiv.append('div').attr('class', 'panel-title').html('Eigenvalues of <b>B</b>');
        const svgE = eigDiv.append('svg').attr('width', eigW).attr('height', eigH);
        const ex = d3.scaleBand().domain(d3.range(N)).range([em.left, eigW - em.right]).padding(0.2);
        const ey = d3.scaleLinear().range([eigH - em.bottom, em.top]);
        const gEAxis = svgE.append('g').attr('transform', `translate(${em.left},0)`);
        svgE.append('g').attr('transform', `translate(0,${eigH - em.bottom})`)
            .call(d3.axisBottom(ex).tickSize(0).tickFormat(i => `λ${'₁₂₃₄₅₆₇₈'[i]}`))
            .call(g => g.select('.domain').remove());
        const gEBars = svgE.append('g');
        const eZero = svgE.append('line').attr('class', 'zero-line')
            .attr('x1', em.left).attr('x2', eigW - em.right);

        const controls = lower.append('div').attr('class', 'demo-controls');
        sliderRow(controls, 'Out-of-plane spread', 0, 2, 0.05, spread, v => v.toFixed(2), v => { spread = v; update(); });
        sliderRow(controls, 'Distance noise', 0, 2, 0.05, sigma, v => v.toFixed(2), v => { sigma = v; update(); });

        const dimRow = controls.append('div').attr('class', 'button-row');
        dimRow.append('span').attr('class', 'row-label').text('Dimensions kept');
        const dimButtons = dimRow.selectAll('button').data([1, 2]).join('button')
            .text(d => `p = ${d}`)
            .on('click', (event, d) => { p = d; update(); });

        controls.append('button').attr('class', 'wide').text('New points')
            .on('click', () => { randomize(); prevAxes = null; update(); });

        const readout = root.append('div').attr('class', 'demo-readout');

        // ---------- 3D projection ----------
        function project(v) {
            const ca = Math.cos(yaw), sa = Math.sin(yaw), cb = Math.cos(pitch), sb = Math.sin(pitch);
            const x1 = v[0] * ca - v[1] * sa, y1 = v[0] * sa + v[1] * ca, z1 = v[2];
            const up = z1 * cb + y1 * sb;
            return {
                px: size / 2 + x1 * scale3,
                py: size / 2 - up * scale3,
                depth: y1 * cb - z1 * sb   // larger = farther from the viewer
            };
        }

        // Screen-space drag (pixels) → world-space displacement in the view plane.
        function unproject(dxPix, dyPix) {
            const ca = Math.cos(yaw), sa = Math.sin(yaw), cb = Math.cos(pitch), sb = Math.sin(pitch);
            const r = dxPix / scale3, u = -dyPix / scale3;
            const x1 = r, y1 = u * sb, z1 = u * cb;
            return [x1 * ca + y1 * sa, -x1 * sa + y1 * ca, z1];
        }

        const clamp = (v, lim) => Math.max(-lim, Math.min(lim, v));
        const drag = d3.drag()
            .on('drag', (event, d) => {
                const [dx, dy, dz] = unproject(event.dx, event.dy);
                const q = pts[d.i];
                q.x = clamp(q.x + dx, LIM_XY);
                q.y = clamp(q.y + dy, LIM_XY);
                if (spread > 0.05) q.zb = clamp(q.zb + dz / spread, LIM_Z / spread);
                update();
            });

        // ---------- compute ----------
        function compute() {
            const X = xyz();

            // Best-fit subspace of the 3D points (what MDS recovers for Euclidean distances).
            const c = [0, 1, 2].map(k => d3.mean(X, x => x[k]));
            const Xc = X.map(x => [x[0] - c[0], x[1] - c[1], x[2] - c[2]]);
            const C = new Float64Array(9);
            for (const x of Xc)
                for (let a = 0; a < 3; a++)
                    for (let b = 0; b < 3; b++) C[a * 3 + b] += x[a] * x[b];
            const pca = jacobiEigen(C, 3);
            const axes = pca.vectors.map((v, k) => {
                const u = Array.from(v);
                // Keep orientation continuous while dragging.
                const ref = prevAxes ? prevAxes[k] : [1, 1, 1];
                if (u[0] * ref[0] + u[1] * ref[1] + u[2] * ref[2] < 0) u.forEach((_, i) => { u[i] = -u[i]; });
                return u;
            });
            prevAxes = axes;
            const coords = Xc.map(x => axes.map(u => x[0] * u[0] + x[1] * u[1] + x[2] * u[2]));
            const target = coords.map(q => [q[0], p >= 2 ? q[1] : 0]);
            const feet = coords.map(q => {
                const f = [...c];
                for (let k = 0; k < p; k++) for (let a = 0; a < 3; a++) f[a] += q[k] * axes[k][a];
                return f;
            });

            const D = new Float64Array(N * N), Dn = new Float64Array(N * N), D2 = new Float64Array(N * N);
            for (let i = 0; i < N; i++) {
                for (let j = 0; j < N; j++) {
                    const d = Math.hypot(X[i][0] - X[j][0], X[i][1] - X[j][1], X[i][2] - X[j][2]);
                    D[i * N + j] = d;
                    const dn = i === j ? 0 : Math.max(0, d + sigma * eps[i * N + j]);
                    Dn[i * N + j] = dn;
                    D2[i * N + j] = dn * dn;
                }
            }
            const B = doubleCenter(D2, N);
            const eig = jacobiEigen(B, N);

            // MDS output is defined up to rotation/reflection; orient it like the
            // best-fit plane so the 3D view and the 2D output line up.
            const Y = procrustes(embed(eig.values, eig.vectors, p, N), target);

            const Dy = new Float64Array(N * N);
            let stress = 0;
            for (let i = 0; i < N; i++)
                for (let j = 0; j < N; j++) {
                    Dy[i * N + j] = Math.hypot(Y[i][0] - Y[j][0], Y[i][1] - Y[j][1]);
                    if (i < j) stress += (Dn[i * N + j] - Dy[i * N + j]) ** 2;
                }
            // Strain ||B - Y Y^T||_F^2 is what classical MDS minimizes; Y is centered,
            // so its Gram matrix is unaffected by the alignment above.
            let strain = 0;
            for (let i = 0; i < N; i++)
                for (let j = 0; j < N; j++)
                    strain += (B[i * N + j] - Y[i][0] * Y[j][0] - Y[i][1] * Y[j][1]) ** 2;
            result = { X, c, axes, coords, feet, target, D, Dn, Dy, Y, values: eig.values, stress, strain };
        }

        // ---------- render ----------
        function render() {
            const { X, c, axes, coords, feet, target, D, Dn, Dy, Y, values, stress, strain } = result;
            const isHot = i => hover && (hover[0] === i || hover[1] === i);
            const P = X.map(project);
            const F = feet.map(project);

            // Faint world axes for orientation
            const axisData = [[[-4.5, 0, 0], [4.5, 0, 0]], [[0, -4.5, 0], [0, 4.5, 0]], [[0, 0, -3], [0, 0, 3]]]
                .map(([a, b]) => [project(a), project(b)]);
            gAxes.selectAll('line').data(axisData).join('line')
                .attr('x1', d => d[0].px).attr('y1', d => d[0].py)
                .attr('x2', d => d[1].px).attr('y2', d => d[1].py);

            // Best-fit plane (p = 2) or line (p = 1)
            const m = 0.8;
            const ext = [0, 1].map(k => d3.max(coords, q => Math.abs(q[k])) + m);
            const at = (a, b) => [0, 1, 2].map(k => c[k] + a * axes[0][k] + b * axes[1][k]);
            if (p >= 2) {
                const quad = [at(-ext[0], -ext[1]), at(ext[0], -ext[1]), at(ext[0], ext[1]), at(-ext[0], ext[1])].map(project);
                gPlane.selectAll('line').remove();
                gPlane.selectAll('polygon').data([quad]).join('polygon')
                    .attr('class', 'fit-plane')
                    .attr('points', d => d.map(q => `${q.px},${q.py}`).join(' '));
            } else {
                const seg = [at(-ext[0], 0), at(ext[0], 0)].map(project);
                gPlane.selectAll('polygon').remove();
                gPlane.selectAll('line').data([seg]).join('line')
                    .attr('class', 'fit-line')
                    .attr('x1', d => d[0].px).attr('y1', d => d[0].py)
                    .attr('x2', d => d[1].px).attr('y2', d => d[1].py);
            }

            // Drop lines from each point to its projection
            gDrop.selectAll('line').data(d3.range(N)).join('line')
                .attr('class', 'drop-line')
                .attr('x1', i => P[i].px).attr('y1', i => P[i].py)
                .attr('x2', i => F[i].px).attr('y2', i => F[i].py);
            gDrop.selectAll('circle').data(d3.range(N)).join('circle')
                .attr('class', 'foot').attr('r', 2.5)
                .attr('cx', i => F[i].px).attr('cy', i => F[i].py);

            gOLine.selectAll('line').data(hover ? [hover] : []).join('line')
                .attr('class', 'pair-line')
                .attr('x1', h => P[h[0]].px).attr('y1', h => P[h[0]].py)
                .attr('x2', h => P[h[1]].px).attr('y2', h => P[h[1]].py);

            // Points, far to near; points behind the plane are dimmed
            const order = d3.range(N).sort((a, b) => P[b].depth - P[a].depth);
            gOPts.selectAll('g.pt')
                .data(order.map(i => ({ i })), d => d.i)
                .join(enter => {
                    const g = enter.append('g').attr('class', 'pt draggable');
                    g.append('circle').attr('r', 9);
                    g.append('text').attr('text-anchor', 'middle').attr('dominant-baseline', 'central')
                        .text(d => LABELS[d.i]);
                    g.call(drag);
                    return g;
                })
                .order()
                .attr('transform', d => `translate(${P[d.i].px},${P[d.i].py})`)
                .attr('opacity', d => p >= 2 && P[d.i].depth > F[d.i].depth + 0.05 ? 0.55 : 1)
                .select('circle').attr('fill', d => isHot(d.i) ? RED : BLUE);

            // Heatmap
            color.domain([0, Math.max(d3.max(Dn), 1e-9)]);
            cells.attr('fill', d => color(Dn[d.i * N + d.j]))
                .attr('stroke', d => hover && ((d.i === hover[0] && d.j === hover[1]) || (d.i === hover[1] && d.j === hover[0])) ? RED : 'none')
                .attr('stroke-width', 2);

            // MDS output, with the noise-free projections as dashed ghosts
            root.select('.p-label').text(p === 1 ? '1D' : '2D');
            gRGhost.selectAll('circle').data(target).join('circle')
                .attr('class', 'ghost').attr('r', 9)
                .attr('cx', d => sx(d[0])).attr('cy', d => sy(d[1]));
            gRGhost.selectAll('line').data(target).join('line')
                .attr('class', 'residual')
                .attr('x1', d => sx(d[0])).attr('y1', d => sy(d[1]))
                .attr('x2', (d, i) => sx(Y[i][0])).attr('y2', (d, i) => sy(Y[i][1]));
            gRLine.selectAll('line').data(hover ? [hover] : []).join('line')
                .attr('class', 'pair-line')
                .attr('x1', h => sx(Y[h[0]][0])).attr('y1', h => sy(Y[h[0]][1]))
                .attr('x2', h => sx(Y[h[1]][0])).attr('y2', h => sy(Y[h[1]][1]));
            gRPts.selectAll('g.pt')
                .data(Y.map((y, i) => ({ i, y })), d => d.i)
                .join(enter => {
                    const g = enter.append('g').attr('class', 'pt');
                    g.append('circle').attr('r', 9);
                    g.append('text').attr('text-anchor', 'middle').attr('dominant-baseline', 'central')
                        .text(d => LABELS[d.i]);
                    return g;
                })
                .attr('transform', d => `translate(${sx(d.y[0])},${sy(d.y[1])})`)
                .select('circle').attr('fill', d => isHot(d.i) ? RED : TEAL);

            // Eigenvalues
            const lo = Math.min(0, d3.min(values)), hi = Math.max(d3.max(values), 1e-9);
            ey.domain([lo, hi]).nice(4);
            gEAxis.call(d3.axisLeft(ey).ticks(4, 's'));
            eZero.attr('y1', ey(0)).attr('y2', ey(0));
            gEBars.selectAll('rect').data(values).join('rect')
                .attr('x', (d, i) => ex(i)).attr('width', ex.bandwidth())
                .attr('y', d => ey(Math.max(d, 0)))
                .attr('height', d => Math.abs(ey(d) - ey(0)))
                .attr('fill', (d, i) => d < 0 ? RED : (i < p ? TEAL : GRAY));

            dimButtons.classed('active', d => d === p);

            // Readout
            const tiny = 1e-9 * Math.abs(values[0]);
            const negCount = values.filter(v => v < -tiny).length;
            if (hover) {
                const [i, j] = hover;
                readout.html(
                    `d(${LABELS[i]}, ${LABELS[j]}): in 3D <b>${D[i * N + j].toFixed(2)}</b>` +
                    (sigma > 0 ? ` · given to MDS <b>${Dn[i * N + j].toFixed(2)}</b>` : '') +
                    ` · in ${p}D output <b>${Dy[i * N + j].toFixed(2)}</b>`);
            } else {
                readout.html(
                    `Strain = <b>${strain.toFixed(1)}</b> · Stress = <b>${stress.toFixed(2)}</b>` +
                    (negCount ? ` · <span class="neg">${negCount} negative eigenvalue${negCount > 1 ? 's' : ''}</span>` : ''));
            }
        }

        function update() { compute(); render(); }
        update();
    }

    // ==================================================================
    // Demo 2: Swiss roll — classical MDS vs. Isomap
    // ==================================================================
    function initIsomapDemo() {
        const root = d3.select('#isomap-demo');
        if (root.empty()) return;

        const T0 = 1.5 * Math.PI, T1 = 4.5 * Math.PI, HEIGHT = 20;
        const arcLen = t => 0.5 * (t * Math.sqrt(1 + t * t) + Math.asinh(t));
        const S0 = arcLen(T0), S1 = arcLen(T1);
        const colormap = d3.interpolateRgbBasis([NAVY, BLUE, TEAL, '#e9c46a']);

        const state = { n: 400, k: 8, noise: 0, seed: 1, showGraph: true, yaw: 0.6, pitch: 1.05 };
        let data = null;    // points + Euclidean distances + MDS embedding
        let graph = null;   // k-NN graph + Isomap embedding

        // ---------- layout ----------
        const row = root.append('div').attr('class', 'isomap-row');
        const left = row.append('div').attr('class', 'demo-panel');
        left.append('div').attr('class', 'panel-title').html('Swiss roll <span class="hint">(drag to rotate)</span>');
        const view3d = makeCanvas(left, 300, 300);
        d3.select(view3d.canvas).attr('class', 'rotatable');

        const right = row.append('div').attr('class', 'embed-col');
        const mdsDiv = right.append('div').attr('class', 'demo-panel');
        mdsDiv.append('div').attr('class', 'panel-title').text('Classical MDS (Euclidean distances)');
        const viewMds = makeCanvas(mdsDiv, 340, 128);
        const isoDiv = right.append('div').attr('class', 'demo-panel');
        isoDiv.append('div').attr('class', 'panel-title').text('Isomap (graph distances)');
        const viewIso = makeCanvas(isoDiv, 340, 128);

        const controls = root.append('div').attr('class', 'demo-controls horizontal');
        const colA = controls.append('div');
        const colB = controls.append('div');
        sliderRow(colA, 'Neighbors <i>k</i>', 2, 40, 1, state.k, v => v, v => { state.k = v; scheduleGraph(); });
        sliderRow(colA, 'Points', 150, 600, 50, state.n, v => v, v => { state.n = v; scheduleData(); });
        sliderRow(colB, 'Noise', 0, 1.5, 0.05, state.noise, v => v.toFixed(2), v => { state.noise = v; scheduleData(); });
        const btnRow = colB.append('div').attr('class', 'button-row');
        const graphToggle = btnRow.append('label').attr('class', 'checkbox-row');
        graphToggle.append('input').attr('type', 'checkbox').property('checked', true)
            .on('change', function () { state.showGraph = this.checked; draw3d(); });
        graphToggle.append('span').text('Show graph');
        btnRow.append('button').text('Resample').on('click', () => { state.seed++; scheduleData(); });

        const readout = root.append('div').attr('class', 'demo-readout');

        // ---------- data ----------
        function generate() {
            const { n, noise, seed } = state;
            const rand = mulberry32(seed * 7919);
            const randn = makeRandn(rand);
            const pos = new Float64Array(n * 3);
            const truth = [];   // unrolled (arc length, height)
            const colors = [];
            for (let i = 0; i < n; i++) {
                // Sample uniformly over the surface: uniform in arc length, invert for t.
                const s = S0 + (S1 - S0) * rand();
                let t = Math.sqrt(2 * s);
                for (let it = 0; it < 8; it++) t -= (arcLen(t) - s) / Math.sqrt(1 + t * t);
                const h = HEIGHT * rand();
                pos[3 * i] = t * Math.cos(t) + noise * randn();
                pos[3 * i + 1] = h - HEIGHT / 2 + noise * randn();
                pos[3 * i + 2] = t * Math.sin(t) + noise * randn();
                truth.push([s, h]);
                colors.push(colormap((s - S0) / (S1 - S0)));
            }
            // Center for the 3D view
            for (let c = 0; c < 3; c++) {
                let m = 0;
                for (let i = 0; i < n; i++) m += pos[3 * i + c];
                m /= n;
                for (let i = 0; i < n; i++) pos[3 * i + c] -= m;
            }
            let radius = 0;
            for (let i = 0; i < n; i++)
                radius = Math.max(radius, Math.hypot(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]));

            const D = new Float64Array(n * n), D2 = new Float64Array(n * n);
            for (let i = 0; i < n; i++)
                for (let j = i + 1; j < n; j++) {
                    const dx = pos[3 * i] - pos[3 * j], dy = pos[3 * i + 1] - pos[3 * j + 1], dz = pos[3 * i + 2] - pos[3 * j + 2];
                    const d2 = dx * dx + dy * dy + dz * dz;
                    D2[i * n + j] = D2[j * n + i] = d2;
                    D[i * n + j] = D[j * n + i] = Math.sqrt(d2);
                }

            // Neighbor order per point (reused whenever k changes)
            const order = [];
            for (let i = 0; i < n; i++) {
                const idx = d3.range(n).filter(j => j !== i);
                idx.sort((a, b) => D[i * n + a] - D[i * n + b]);
                order.push(Int32Array.from(idx.slice(0, 60)));
            }

            const eig = topEigen(doubleCenter(D2, n), n, 2, 3);
            const mdsY = procrustes(embed(eig.values, eig.vectors, 2, n), truth);

            data = { n, pos, truth, colors, radius, D, order, mdsY };
        }

        function buildGraph() {
            const { n, D, order, truth } = data;
            const k = state.k;
            const adj = Array.from({ length: n }, () => []);
            const seen = new Set();
            const edges = [];
            for (let i = 0; i < n; i++) {
                for (let r = 0; r < k; r++) {
                    const j = order[i][r];
                    const a = Math.min(i, j), b = Math.max(i, j);
                    const key = a * n + b;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    const w = D[a * n + b];
                    adj[a].push(b, w);
                    adj[b].push(a, w);
                    // A "short circuit" jumps between layers: the true distance along the
                    // sheet is far longer than the straight-line hop.
                    const geo = Math.hypot(truth[a][0] - truth[b][0], truth[a][1] - truth[b][1]);
                    edges.push({ a, b, shortcut: geo > 3 * w && geo > 10 });
                }
            }

            // Connected components (union–find)
            const parent = Int32Array.from(d3.range(n));
            const find = x => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
            for (const e of edges) parent[find(e.a)] = find(e.b);
            let components = 0;
            for (let i = 0; i < n; i++) if (find(i) === i) components++;

            let isoY = null;
            if (components === 1) {
                const G = allPairsShortestPaths(n, adj);
                for (let i = 0; i < n * n; i++) G[i] *= G[i];
                const eig = topEigen(doubleCenter(G, n), n, 2, 5);
                isoY = procrustes(embed(eig.values, eig.vectors, 2, n), truth);
            }

            graph = {
                edges,
                components,
                shortcuts: edges.filter(e => e.shortcut).length,
                isoY
            };
        }

        // ---------- drawing ----------
        function draw3d() {
            const { ctx, w, h } = view3d;
            const { n, pos, colors, radius } = data;
            ctx.clearRect(0, 0, w, h);

            const cy = Math.cos(state.yaw), sy = Math.sin(state.yaw);
            const cp = Math.cos(state.pitch), sp = Math.sin(state.pitch);
            const scale = (Math.min(w, h) / 2 - 10) / radius;
            const px = new Float64Array(n), py = new Float64Array(n), pz = new Float64Array(n);
            for (let i = 0; i < n; i++) {
                const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2];
                const x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
                const y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
                px[i] = w / 2 + x1 * scale;
                py[i] = h / 2 - y2 * scale;
                pz[i] = z2;
            }

            if (state.showGraph && graph) {
                ctx.lineWidth = 0.6;
                ctx.strokeStyle = 'rgba(40, 40, 40, 0.18)';
                ctx.beginPath();
                for (const e of graph.edges) {
                    if (e.shortcut) continue;
                    ctx.moveTo(px[e.a], py[e.a]);
                    ctx.lineTo(px[e.b], py[e.b]);
                }
                ctx.stroke();
            }

            const idx = d3.range(n).sort((a, b) => pz[a] - pz[b]);
            for (const i of idx) {
                ctx.beginPath();
                ctx.arc(px[i], py[i], 2.6, 0, 2 * Math.PI);
                ctx.fillStyle = colors[i];
                ctx.fill();
            }

            if (state.showGraph && graph && graph.shortcuts) {
                ctx.lineWidth = 1.6;
                ctx.strokeStyle = RED;
                ctx.beginPath();
                for (const e of graph.edges) {
                    if (!e.shortcut) continue;
                    ctx.moveTo(px[e.a], py[e.a]);
                    ctx.lineTo(px[e.b], py[e.b]);
                }
                ctx.stroke();
            }
        }

        function drawEmbedding(view, Y, message) {
            const { ctx, w, h } = view;
            ctx.clearRect(0, 0, w, h);
            ctx.strokeStyle = '#ddd';
            ctx.lineWidth = 1;
            ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
            if (!Y) {
                ctx.fillStyle = RED;
                ctx.font = '13px -apple-system, Helvetica, Arial, sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(message, w / 2, h / 2);
                return;
            }
            const xs = d3.extent(Y, d => d[0]), ys = d3.extent(Y, d => d[1]);
            const m = 8;
            const scale = Math.min((w - 2 * m) / Math.max(xs[1] - xs[0], 1e-9), (h - 2 * m) / Math.max(ys[1] - ys[0], 1e-9));
            const ox = w / 2 - scale * (xs[0] + xs[1]) / 2, oy = h / 2 + scale * (ys[0] + ys[1]) / 2;
            for (let i = 0; i < Y.length; i++) {
                ctx.beginPath();
                ctx.arc(ox + scale * Y[i][0], oy - scale * Y[i][1], 2.2, 0, 2 * Math.PI);
                ctx.fillStyle = data.colors[i];
                ctx.fill();
            }
        }

        function drawAll() {
            draw3d();
            drawEmbedding(viewMds, data.mdsY);
            drawEmbedding(viewIso, graph.isoY,
                `Graph has ${graph.components} disconnected pieces: increase k`);

            let msg = `k = ${state.k} · ${graph.edges.length} edges · `;
            if (graph.components > 1) {
                msg += `<span class="neg">${graph.components} connected components</span>, so some geodesic distances are infinite`;
            } else if (graph.shortcuts) {
                msg += `<span class="neg">${graph.shortcuts} short-circuit edge${graph.shortcuts > 1 ? 's' : ''}</span> (red) cut across the roll`;
            } else {
                msg += 'graph is connected and follows the sheet';
            }
            readout.html(msg);
        }

        const scheduleData = scheduler(() => { generate(); buildGraph(); drawAll(); });
        const scheduleGraph = scheduler(() => { buildGraph(); drawAll(); });
        const scheduleDraw3d = scheduler(draw3d);

        // ---------- rotation ----------
        let dragFrom = null;
        view3d.canvas.addEventListener('pointerdown', e => {
            dragFrom = [e.clientX, e.clientY];
            view3d.canvas.setPointerCapture(e.pointerId);
        });
        view3d.canvas.addEventListener('pointermove', e => {
            if (!dragFrom) return;
            state.yaw += (e.clientX - dragFrom[0]) * 0.01;
            state.pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, state.pitch + (e.clientY - dragFrom[1]) * 0.01));
            dragFrom = [e.clientX, e.clientY];
            scheduleDraw3d();
        });
        const endDrag = () => { dragFrom = null; };
        view3d.canvas.addEventListener('pointerup', endDrag);
        view3d.canvas.addEventListener('pointercancel', endDrag);

        generate();
        buildGraph();
        drawAll();
    }

    function init() {
        initMdsDemo();
        initIsomapDemo();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
