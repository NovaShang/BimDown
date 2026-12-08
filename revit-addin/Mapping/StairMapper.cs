namespace BimDown.RevitAddin.Mapping;

/// <summary>One stair run in meters: walking line from the bottom riser to the top.</summary>
/// <param name="Style">StairsRunStyle name (Straight, Winder, Spiral, Sketched)</param>
public record StairRunInput(string Id, double X0, double Y0, double Z0, double X1, double Y1, double Z1,
    double Width, int Risers, string Style = "Straight");

/// <summary>An upward horizontal face of a sketched stair's solid, metres: its outline and top z.</summary>
public record StairFaceInput(IReadOnlyList<(double X, double Y)> Outline, double Z);

/// <summary>A landing rebuilt from a sketched stair: outline and top z (metres).</summary>
public record StairLandingInput(string Id, IReadOnlyList<(double X, double Y)> Outline, double Z);

/// <summary>
/// Revit stair by component → stair / stair_run rows: the lowest run is the
/// stair's own line, the others become stair_run rows, and the run directions
/// decide stair_type.
/// </summary>
public static class StairMapper
{
    public static IReadOnlyList<StairRunInput> Order(IEnumerable<StairRunInput> runs) =>
        runs.OrderBy(r => r.Z0).ThenBy(r => r.Z1).ToList();

    /// <summary>Overall shape (IfcStairTypeEnum subset) from the ordered runs.</summary>
    public static string Classify(IReadOnlyList<StairRunInput> ordered)
    {
        if (ordered.Count == 0) return "straight";
        if (ordered.Any(r => r.Style == "Spiral")) return "spiral";
        if (ordered.Any(r => r.Style == "Winder")) return "winder";

        var turn = 0.0;
        for (var i = 1; i < ordered.Count; i++)
        {
            var a = Math.Atan2(ordered[i - 1].Y1 - ordered[i - 1].Y0, ordered[i - 1].X1 - ordered[i - 1].X0);
            var b = Math.Atan2(ordered[i].Y1 - ordered[i].Y0, ordered[i].X1 - ordered[i].X0);
            var d = b - a;
            while (d > Math.PI) d -= 2 * Math.PI;
            while (d < -Math.PI) d += 2 * Math.PI;
            turn += d;
        }
        var deg = Math.Abs(turn) * 180 / Math.PI;
        if (ordered.Count == 1 || deg < 20) return ordered.Any(r => r.Style == "Sketched") ? "curved" : "straight";
        if (deg < 135) return "quarter_turn";
        if (deg < 225) return "half_turn";
        return "spiral";
    }

    /// <summary>
    /// Fields of a stair_run row hosted on <paramref name="stairUid"/> (its 3D line
    /// goes into the row's start_* / end_* geometry fields).
    /// </summary>
    public static Dictionary<string, string?> RunRow(StairRunInput r, string stairUid) => new()
    {
        ["id"] = r.Id,
        ["host_id"] = stairUid,
        ["width"] = r.Width > 0 ? Names.Num(r.Width, 3) : null,
        ["step_count"] = r.Risers > 0 ? r.Risers.ToString(System.Globalization.CultureInfo.InvariantCulture) : null,
        ["start_x"] = Names.Num(r.X0), ["start_y"] = Names.Num(r.Y0), ["start_z"] = Names.Num(r.Z0),
        ["end_x"] = Names.Num(r.X1), ["end_y"] = Names.Num(r.Y1), ["end_z"] = Names.Num(r.Z1),
    };

    /// <summary>
    /// Side (looking up the stair) of a railing hosted on it: the sign of the
    /// cross product of the nearest run's direction and the vector to the railing's
    /// path midpoint.
    /// </summary>
    public static string RailingSide(IReadOnlyList<StairRunInput> runs, double px, double py)
    {
        // Side of the run nearest in plan: on a U stair the outer railing of run 2 is
        // geometrically opposite the outer railing of run 1, yet both are on the same side.
        var best = runs[0];
        var bestD = double.MaxValue;
        foreach (var r in runs)
        {
            var dx = r.X1 - r.X0; var dy = r.Y1 - r.Y0;
            var l2 = dx * dx + dy * dy;
            var t = l2 < 1e-12 ? 0 : Math.Clamp(((px - r.X0) * dx + (py - r.Y0) * dy) / l2, 0, 1);
            var ex = r.X0 + t * dx - px; var ey = r.Y0 + t * dy - py;
            var d = ex * ex + ey * ey;
            if (d < bestD) { bestD = d; best = r; }
        }
        return RailingSide(best, px, py);
    }

    /// <summary>Side of a point relative to one run (cross product sign).</summary>
    public static string RailingSide(StairRunInput firstRun, double px, double py)
    {
        var dx = firstRun.X1 - firstRun.X0;
        var dy = firstRun.Y1 - firstRun.Y0;
        var mx = (firstRun.X0 + firstRun.X1) / 2;
        var my = (firstRun.Y0 + firstRun.Y1) / 2;
        var cross = dx * (py - my) - dy * (px - mx);
        return cross >= 0 ? "left" : "right";
    }

    /// <summary>
    /// Runs and landings of a sketched (pre-2013 "legacy") stair, which has no run
    /// API, rebuilt from the upward faces of its solid on one storey
    /// (<paramref name="baseZ"/>..<paramref name="topZ"/>): tread faces (0.12–0.6 m
    /// deep) in z order form a run until a landing face (deeper than 0.6 m) or a
    /// turn; nosing slivers and stringer tops (under 0.12 m) are ignored. A run of
    /// k treads has k + 1 risers; its line starts at the first riser and runs
    /// risers × going (the spec's convention: the last tread is the landing / floor).
    /// </summary>
    public static (List<StairRunInput> Runs, List<StairLandingInput> Landings) FromFaces(
        string stairId, IEnumerable<StairFaceInput> faces, double baseZ, double topZ)
    {
        var items = new List<(Box B, double Z, bool Landing, StairFaceInput F)>();
        foreach (var f in faces)
        {
            if (f.Outline.Count < 3 || f.Z <= baseZ + 0.01 || f.Z >= topZ - 0.01) continue;
            var b = BoxOf(f.Outline);
            if (b.W < 0.12) continue;
            if (b.W <= 0.6 && b.L >= 0.5) items.Add((b, f.Z, false, f));
            else if (b.W > 0.6) items.Add((b, f.Z, true, f));
        }
        items.Sort((a, b) => a.Z.CompareTo(b.Z));

        var runs = new List<StairRunInput>();
        var landings = new List<StairLandingInput>();
        var treads = new List<(Box B, double Z)>();
        (double X, double Y)? lastLanding = null;

        void Flush()
        {
            if (treads.Count >= 2 || (treads.Count == 1 && lastLanding is not null))
            {
                var c0 = treads[0].B; var ck = treads[^1].B;
                double dx, dy, g, h;
                if (treads.Count >= 2)
                {
                    dx = ck.Cx - c0.Cx; dy = ck.Cy - c0.Cy;
                    var len = Math.Sqrt(dx * dx + dy * dy);
                    g = len / (treads.Count - 1); dx /= len; dy /= len;
                    h = (treads[^1].Z - treads[0].Z) / (treads.Count - 1);
                }
                else
                {
                    // One tread after a landing: walk along its short axis, away from the landing.
                    dx = c0.Vx; dy = c0.Vy;
                    if (dx * (c0.Cx - lastLanding!.Value.X) + dy * (c0.Cy - lastLanding.Value.Y) < 0) { dx = -dx; dy = -dy; }
                    g = c0.W; h = treads[0].Z - (runs.Count > 0 ? runs[^1].Z1 : baseZ);
                }
                var risers = treads.Count + 1;
                var sx = c0.Cx - dx * g / 2; var sy = c0.Cy - dy * g / 2; var sz = treads[0].Z - h;
                runs.Add(new StairRunInput($"{stairId}:run{runs.Count + 1}",
                    Math.Round(sx, 4), Math.Round(sy, 4), Math.Round(sz, 4),
                    Math.Round(sx + dx * g * risers, 4), Math.Round(sy + dy * g * risers, 4), Math.Round(sz + h * risers, 4),
                    Math.Round(c0.L, 3), risers));
            }
            treads.Clear();
        }

        foreach (var it in items)
        {
            if (it.Landing)
            {
                Flush();
                landings.Add(new StairLandingInput($"{stairId}:landing{landings.Count + 1}", it.F.Outline, it.Z));
                lastLanding = (it.B.Cx, it.B.Cy);
                continue;
            }
            if (treads.Count >= 1)
            {
                var p = treads[^1].B;
                var sx = it.B.Cx - p.Cx; var sy = it.B.Cy - p.Cy;
                var step = Math.Sqrt(sx * sx + sy * sy);
                var turned = false;
                if (treads.Count >= 2)
                {
                    var q = treads[^2].B;
                    var ax = p.Cx - q.Cx; var ay = p.Cy - q.Cy;
                    var al = Math.Sqrt(ax * ax + ay * ay);
                    turned = al > 1e-6 && step > 1e-6 && (ax * sx + ay * sy) / (al * step) < Math.Cos(Math.PI / 6);
                }
                if (step > 1.0 || turned) Flush();
            }
            treads.Add((it.B, it.Z));
        }
        Flush();
        return (runs, landings);
    }

    /// <summary>Box of an outline along its longest edge: length L (along u), depth W, centre.</summary>
    record struct Box(double L, double W, double Cx, double Cy, double Vx, double Vy);

    static Box BoxOf(IReadOnlyList<(double X, double Y)> pts)
    {
        double ux = 1, uy = 0, best = -1;
        for (var i = 0; i < pts.Count; i++)
        {
            var a = pts[i]; var b = pts[(i + 1) % pts.Count];
            var l = Math.Sqrt((b.X - a.X) * (b.X - a.X) + (b.Y - a.Y) * (b.Y - a.Y));
            if (l > best) { best = l; ux = (b.X - a.X) / l; uy = (b.Y - a.Y) / l; }
        }
        double vx = -uy, vy = ux;
        double u0 = double.MaxValue, u1 = double.MinValue, v0 = double.MaxValue, v1 = double.MinValue;
        foreach (var p in pts)
        {
            var u = p.X * ux + p.Y * uy; var v = p.X * vx + p.Y * vy;
            u0 = Math.Min(u0, u); u1 = Math.Max(u1, u); v0 = Math.Min(v0, v); v1 = Math.Max(v1, v);
        }
        var cu = (u0 + u1) / 2; var cv = (v0 + v1) / 2;
        return new Box(u1 - u0, v1 - v0, cu * ux + cv * vx, cu * uy + cv * vy, vx, vy);
    }
}
