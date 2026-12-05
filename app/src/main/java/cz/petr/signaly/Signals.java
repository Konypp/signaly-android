package cz.petr.signaly;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Stejná pravidla jako assets/web/logic.js (a backtest/smc_backtest.py), jen pro upozornění na pozadí.
 * Počítá se z uzavřených svíček: poslední (rozpracovanou) svíčku vynecháváme.
 */
public final class Signals {
    public static final class K {
        public final long t; public final double o, h, l, c;
        public K(long t, double o, double h, double l, double c) { this.t = t; this.o = o; this.h = h; this.l = l; this.c = c; }
    }

    public static final class Alert {
        public final String id, title, strat; public final boolean tested, isShort; public final long t; public double price = Double.NaN;
        Alert(String id, String title, String strat, boolean tested, boolean isShort, long t) {
            this.id = id; this.title = title; this.strat = strat; this.tested = tested; this.isShort = isShort; this.t = t;
        }
    }

    static final double FVG_MIN = 0.004, RR = 2;
    static final int WAIT = 10, MAX_HOLD = 30;

    // ----------------------------------------------------------- Donchian 55/20
    static Double[][] donchian(List<K> k, int n) {
        Double[] hi = new Double[k.size()], lo = new Double[k.size()];
        for (int i = n; i < k.size(); i++) {
            double h = Double.NEGATIVE_INFINITY, l = Double.POSITIVE_INFINITY;
            for (int j = i - n; j < i; j++) { h = Math.max(h, k.get(j).h); l = Math.min(l, k.get(j).l); }
            hi[i] = h; lo[i] = l;
        }
        return new Double[][]{hi, lo};
    }

    /** Události Donchian na indexu idx: [longEntry, longExit, shortEntry, shortExit]. */
    static boolean[] donchianAt(List<K> k, int idx) {
        Double[][] e = donchian(k, 55), x = donchian(k, 20);
        int L = 0, S = 0;
        boolean[] ev = new boolean[4];
        for (int i = 0; i <= idx; i++) {
            double c = k.get(i).c;
            boolean le = false, lx = false, se = false, sx = false;
            if (L == 0 && e[0][i] != null && c > e[0][i]) { L = 1; le = true; }
            else if (L == 1 && x[1][i] != null && c < x[1][i]) { L = 0; lx = true; }
            if (S == 0 && e[1][i] != null && c < e[1][i]) { S = 1; se = true; }
            else if (S == 1 && x[0][i] != null && c > x[0][i]) { S = 0; sx = true; }
            if (i == idx) { ev[0] = le; ev[1] = lx; ev[2] = se; ev[3] = sx; }
        }
        return ev;
    }

    // ----------------------------------------------------------- FVG pullback
    static final class Fvg { int i; double top, bot; }
    static final class Trade { int setupI, ei = -1, xi = -1; double epx, stop, target, xpx, ret; String why; }
    static final class FvgResult { List<Trade> trades = new ArrayList<>(); Trade pending; Trade open; }

    static FvgResult fvgTrades(List<K> k, boolean isLong) {
        int n = k.size();
        Map<Integer, Fvg> sig = new HashMap<>();
        for (int i = 2; i < n; i++) {
            Fvg f = null;
            if (isLong) {
                double up = k.get(i).l - k.get(i - 2).h;
                if (up > 0 && up / k.get(i - 2).h > FVG_MIN) { f = new Fvg(); f.top = k.get(i).l; f.bot = k.get(i - 2).h; }
            } else {
                double dn = k.get(i - 2).l - k.get(i).h;
                if (dn > 0 && dn / k.get(i - 2).l > FVG_MIN) { f = new Fvg(); f.top = k.get(i - 2).l; f.bot = k.get(i).h; }
            }
            if (f != null) { f.i = i; sig.put(i, f); }
        }
        FvgResult res = new FvgResult();
        int i = 0;
        while (i < n) {
            Fvg f = sig.get(i);
            if (f == null) { i++; continue; }
            double px = isLong ? f.top : f.bot, stop = isLong ? f.bot : f.top;
            int ei = -1; double epx = 0;
            for (int j = i + 1; j < Math.min(i + 1 + WAIT, n); j++) {
                K c = k.get(j);
                if (isLong ? c.l <= px : c.h >= px) { ei = j; epx = isLong ? Math.min(px, c.o) : Math.max(px, c.o); break; }
            }
            if (ei < 0) {
                if (i + WAIT >= n) {
                    Trade p = new Trade(); p.setupI = i; p.epx = px; p.stop = stop;
                    p.target = isLong ? px + RR * (px - stop) : px - RR * (stop - px);
                    res.pending = p;
                }
                i++; continue;
            }
            double risk = isLong ? epx - stop : stop - epx;
            if (risk <= 0) { i++; continue; }
            Trade t = new Trade(); t.setupI = i; t.ei = ei; t.epx = epx; t.stop = stop;
            t.target = isLong ? epx + RR * risk : epx - RR * risk;
            K e = k.get(ei);
            if (isLong ? e.l <= stop : e.h >= stop) { t.xi = ei; t.xpx = stop; t.why = "stop"; }
            for (int j = ei + 1; t.xi < 0 && j < Math.min(ei + 1 + MAX_HOLD, n); j++) {
                K c = k.get(j);
                if (isLong ? c.l <= stop : c.h >= stop) { t.xi = j; t.xpx = isLong ? Math.min(stop, c.o) : Math.max(stop, c.o); t.why = "stop"; }
                else if (isLong ? c.h >= t.target : c.l <= t.target) { t.xi = j; t.xpx = isLong ? Math.max(t.target, c.o) : Math.min(t.target, c.o); t.why = "cíl"; }
            }
            if (t.xi < 0) {
                if (ei + MAX_HOLD >= n) { res.open = t; res.trades.add(t); break; }
                t.xi = ei + MAX_HOLD; t.xpx = k.get(t.xi).c; t.why = "čas";
            }
            t.ret = isLong ? t.xpx / t.epx - 1 : t.epx / t.xpx - 1;
            res.trades.add(t);
            res.pending = null;
            i = t.xi + 1;
        }
        return res;
    }

    // ----------------------------------------------------------- souhrn
    public static List<Alert> analyze(List<K> all) {
        List<Alert> out = new ArrayList<>();
        if (all.size() < 60) return out;
        List<K> k = all.subList(0, all.size() - 1);
        int last = k.size() - 1;
        long t = k.get(last).t;
        boolean[] d = donchianAt(k, last);
        double c = k.get(last).c;
        if (d[0]) out.add(new Alert("don-long-entry", "KOUPIT / LONG: close nad 55svíčkovým maximem (" + fmt(c) + ")", "Donchian 55/20", true, false, t));
        if (d[1]) out.add(new Alert("don-long-exit", "PRODAT / zavřít long: close pod 20svíčkovým minimem (" + fmt(c) + ")", "Donchian 55/20", true, false, t));
        if (d[2]) out.add(new Alert("don-short-entry", "SHORT: close pod 55svíčkovým minimem (" + fmt(c) + ")", "Donchian 55/20", false, true, t));
        if (d[3]) out.add(new Alert("don-short-exit", "Zavřít SHORT: close nad 20svíčkovým maximem (" + fmt(c) + ")", "Donchian 55/20", false, true, t));
        for (int s = 0; s < 2; s++) {
            boolean L = s == 0;
            String side = L ? "long" : "short";
            FvgResult r = fvgTrades(k, L);
            if (r.pending != null && r.pending.setupI == last)
                out.add(new Alert("fvg-" + side + "-setup", (L ? "Nová býčí" : "Nová medvědí") + " FVG: limit " + (L ? "buy " : "sell ") + fmt(r.pending.epx)
                        + ", stop " + fmt(r.pending.stop) + ", cíl " + fmt(r.pending.target) + " (platí " + WAIT + " svíček)", "FVG pullback", L, !L, t));
            if (r.pending != null && r.pending.setupI == last) out.get(out.size() - 1).price = r.pending.epx;
            Trade lt = r.trades.isEmpty() ? null : r.trades.get(r.trades.size() - 1);
            if (lt != null && lt.ei == last)
                out.add(new Alert("fvg-" + side + "-fill", (L ? "LONG" : "SHORT") + " vstup na FVG za " + fmt(lt.epx) + ", stop " + fmt(lt.stop) + ", cíl " + fmt(lt.target), "FVG pullback", L, !L, t));
            if (lt != null && lt.xi == last)
                out.add(new Alert("fvg-" + side + "-exit", "FVG " + side + " uzavřen (" + lt.why + ") za " + fmt(lt.xpx) + ", " + String.format(Locale.ROOT, "%.1f", lt.ret * 100).replace('.', ',') + " %", "FVG pullback", L, !L, t));
        }
        return out;
    }

    // ----------------------------------------------------------- sweep 12h + BOS 1h (stejně jako sweepBos v logic.js)
    public static final class SbTrade { public long sweepT, et; public int ei, xi = -1; public double sweepLow, level, epx, stop, target, ref, xpx; }

    static List<int[]> pivotsLow(List<K> k, int w) { return pivotList(k, w, false); }
    static List<int[]> pivotsHigh(List<K> k, int w) { return pivotList(k, w, true); }
    private static List<int[]> pivotList(List<K> k, int w, boolean high) {
        List<int[]> out = new ArrayList<>();
        for (int i = w; i < k.size() - w; i++) {
            boolean ok = true;
            for (int j = i - w; j <= i + w && ok; j++) {
                if (j == i) continue;
                if (high ? k.get(j).h >= k.get(i).h : k.get(j).l <= k.get(i).l) ok = false;
            }
            if (ok) out.add(new int[]{i});
        }
        return out;
    }

    /** Obchody strategie; k12 a k1 jen uzavřené svíčky. */
    public static List<SbTrade> sweepBos(List<K> k12, List<K> k1) {
        final int w12 = 3, w1 = 3, window = 24, hold = 72; final double rr = 2;
        List<int[]> ls = pivotsLow(k12, w12), hs = pivotsHigh(k1, w1);
        List<SbTrade> trades = new ArrayList<>();
        int li = 0, loI = -1; boolean loUsed = false;
        int busyUntil = -1;
        for (int i = 0; i < k12.size(); i++) {
            while (li < ls.size() && ls.get(li)[0] + w12 <= i) { loI = ls.get(li)[0]; loUsed = false; li++; }
            if (loI < 0 || loUsed) continue;
            double lvl = k12.get(loI).l;
            K c12 = k12.get(i);
            if (!(c12.l < lvl && c12.c > lvl)) continue;
            loUsed = true;
            long tClose = c12.t + 43200;
            int j0 = idxAt(k1, tClose), jStart = idxAt(k1, c12.t);
            if (j0 >= k1.size() || j0 <= busyUntil) continue;
            int entry = -1; double ref = 0;
            for (int j = j0; j < Math.min(j0 + window, k1.size()); j++) {
                if (k1.get(j).c < c12.l) break;
                int refI = -1;
                for (int h = hs.size() - 1; h >= 0; h--) { int pi = hs.get(h)[0]; if (pi + w1 > j) continue; if (pi < jStart) break; refI = pi; break; }
                if (refI >= 0 && k1.get(j).c > k1.get(refI).h) { entry = j; ref = k1.get(refI).h; break; }
            }
            if (entry < 0) continue;
            double epx = k1.get(entry).c, stop = c12.l, risk = epx - stop;
            if (risk <= 0) continue;
            SbTrade t = new SbTrade();
            t.sweepT = c12.t; t.sweepLow = c12.l; t.level = lvl; t.ei = entry; t.et = k1.get(entry).t; t.epx = epx; t.stop = stop; t.target = epx + rr * risk; t.ref = ref;
            for (int j = entry + 1; j < Math.min(entry + 1 + hold, k1.size()); j++) {
                K c = k1.get(j);
                if (c.l <= stop) { t.xi = j; t.xpx = Math.min(stop, c.o); break; }
                if (c.h >= t.target) { t.xi = j; t.xpx = Math.max(t.target, c.o); break; }
            }
            if (t.xi < 0) {
                if (entry + hold >= k1.size()) { trades.add(t); busyUntil = k1.size(); continue; }
                t.xi = entry + hold; t.xpx = k1.get(t.xi).c;
            }
            trades.add(t); busyUntil = t.xi;
        }
        return trades;
    }

    static int idxAt(List<K> k, long t) {
        int lo = 0, hi = k.size();
        while (lo < hi) { int m = (lo + hi) >>> 1; if (k.get(m).t < t) lo = m + 1; else hi = m; }
        return lo;
    }

        static String fmt(double p) {
        int d = p >= 1000 ? 1 : p >= 10 ? 2 : p >= 1 ? 3 : p >= 0.01 ? 5 : 8;
        return String.format(Locale.ROOT, "%." + d + "f", p).replace('.', ',');
    }
}
