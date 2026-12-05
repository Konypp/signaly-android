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
        public final String id, title, strat; public final boolean tested, isShort; public final long t;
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
            Trade lt = r.trades.isEmpty() ? null : r.trades.get(r.trades.size() - 1);
            if (lt != null && lt.ei == last)
                out.add(new Alert("fvg-" + side + "-fill", (L ? "LONG" : "SHORT") + " vstup na FVG za " + fmt(lt.epx) + ", stop " + fmt(lt.stop) + ", cíl " + fmt(lt.target), "FVG pullback", L, !L, t));
            if (lt != null && lt.xi == last)
                out.add(new Alert("fvg-" + side + "-exit", "FVG " + side + " uzavřen (" + lt.why + ") za " + fmt(lt.xpx) + ", " + String.format(Locale.ROOT, "%.1f", lt.ret * 100).replace('.', ',') + " %", "FVG pullback", L, !L, t));
        }
        return out;
    }

    static String fmt(double p) {
        int d = p >= 1000 ? 1 : p >= 10 ? 2 : p >= 1 ? 3 : p >= 0.01 ? 5 : 8;
        return String.format(Locale.ROOT, "%." + d + "f", p).replace('.', ',');
    }
}
