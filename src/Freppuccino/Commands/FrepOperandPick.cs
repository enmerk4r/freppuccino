using System.Drawing;
using Freppuccino.Csg;
using Freppuccino.Sdf;
using Freppuccino.Selection;
using Freppuccino.Ui;
using Rhino;
using Rhino.Commands;
using Rhino.Display;
using Rhino.DocObjects;
using Rhino.Geometry;
using Rhino.Input;
using Rhino.Input.Custom;

namespace Freppuccino.Commands;

public sealed class FrepOperandPick
{
    public static FrepOperandPick? Active { get; private set; }

    static readonly Color BaseColor = Color.FromArgb(40, 110, 220);
    static readonly Color OperandColor = Color.FromArgb(225, 90, 40);

    readonly RhinoDoc doc;
    readonly string command;
    readonly string verb;
    readonly bool difference;
    readonly List<FrepOperand> operands;
    readonly GetObject go = new();
    readonly Dots dots;
    Dictionary<string, (string Label, string Type)> labels = [];
    List<(Point3d At, string Text, Color Color)> marks = [];
    BoundingBox marksBox = BoundingBox.Empty;

    FrepOperandPick(RhinoDoc doc, string command, string verb, bool difference, List<FrepOperand> operands)
    {
        this.doc = doc;
        this.command = command;
        this.verb = verb;
        this.difference = difference;
        this.operands = operands;
        dots = new Dots(this);
    }

    public static Result Run(RhinoDoc doc, string command, string verb, bool difference, OptionDouble k, List<FrepOperand> operands)
    {
        var pick = new FrepOperandPick(doc, command, verb, difference, operands);
        Active = pick;
        FrepSelection.Clear(doc);
        foreach (var o in operands) pick.Highlight(o, true);
        pick.Refresh();
        pick.dots.Enabled = true;
        doc.Views.Redraw();
        try
        {
            using var session = FrepPicker.BeginSession((d, o) => { if (d == doc) pick.Post(o); });
            return pick.Loop(k);
        }
        finally
        {
            Active = null;
            pick.dots.Enabled = false;
            FrepSelection.Clear(doc);
            doc.Views.Redraw();
        }
    }

    public void Post(FrepOperand o) => GetBaseClass.PostCustomMessage(o);

    public void PostPanel(IEnumerable<string> keys)
    {
        var tree = FrepTrees.Get(doc);
        foreach (var key in keys)
        {
            if (FrepTree.TryParseName(key, out var n) && tree.Find(n) != null)
            {
                if (NodeOperand(n, toRoot: true) is { } node) Post(node);
                else RhinoApp.WriteLine($"{command}: {Label(FrepOperand.Node(n))} is hidden or inside a hidden group; show it to use it.");
            }
            else if (Guid.TryParse(key, out var id))
            {
                if (ObjectOperand(id) is { } o) Post(o);
                else RhinoApp.WriteLine($"{command}: {Label(FrepOperand.Object(id))} is inside a hidden group; show the group to use it.");
            }
        }
    }

    FrepOperand? ObjectOperand(Guid id)
    {
        if (FrepSelection.InstanceOf(doc, id) is { } inst) return inst.Root;
        var o = FrepOperand.Object(id);
        return FrepTrees.Get(doc).IsReferenced(o) ? null : o;
    }

    FrepOperand? NodeOperand(int n, bool toRoot)
    {
        var o = FrepOperand.Node(n);
        var (roots, instances) = FrepSelection.Structure(doc);
        if (roots.Contains(o)) return o;
        var reached = instances.Where(i => i.Path.Contains(n)).Select(i => i.Root).Distinct().ToList();
        if (reached.Count == 0) return null;
        return toRoot && reached.Count == 1 ? reached[0] : o;
    }

    Result Loop(OptionDouble k)
    {
        go.SetCustomGeometryFilter((o, _, _) => NativePickable(o));
        go.AcceptString(true);
        go.AcceptNothing(true);
        go.AcceptCustomMessage(true);
        go.EnablePreSelect(false, true);
        go.EnableClearObjectsOnEntry(true);
        go.EnableUnselectObjectsOnExit(false);
        go.DeselectAllBeforePostSelect = false;
        go.AddOptionDouble("Blend", ref k);
        while (true)
        {
            go.SetCommandPrompt(Prompt());
            switch (go.Get())
            {
                case GetResult.CustomMessage:
                    if (go.CustomMessage() is FrepOperand picked) Toggle(picked);
                    continue;
                case GetResult.Object:
                    var id = go.Object(0).ObjectId;
                    if (ObjectOperand(id) is { } native) Toggle(native);
                    continue;
                case GetResult.String:
                    var text = go.StringResult();
                    if (!FrepTree.TryParseName(text, out var n) || FrepTrees.Get(doc).Find(n) == null) RhinoApp.WriteLine($"No node \"{text}\".");
                    else if (NodeOperand(n, toRoot: false) is { } typed) Toggle(typed);
                    else RhinoApp.WriteLine($"{command}: {text} is hidden or inside a hidden group; show it to use it.");
                    continue;
                case GetResult.Option:
                    continue;
                case GetResult.Nothing:
                    if (operands.Count == 0) return Result.Cancel;
                    if (operands.Count >= 2) return Result.Success;
                    RhinoApp.WriteLine(difference
                        ? $"{command}: pick at least one object to subtract from {Label(operands[0])}, or press Esc."
                        : $"{command}: pick at least 2 objects to {verb}, or press Esc.");
                    continue;
                default:
                    return go.CommandResult();
            }
        }
    }

    bool NativePickable(RhinoObject o)
    {
        if (SdfUserText.ReadType(o.Attributes) == null) return false;
        if (doc.Views.ActiveView?.ActiveViewport is { } vp && FrepPicker.IsFrepView(vp)) return false;
        return ObjectOperand(o.Id) != null;
    }

    void Toggle(FrepOperand o)
    {
        if (difference && operands.Count > 1 && operands[0] == o)
        {
            RhinoApp.WriteLine($"{command}: {Label(o)} is the base.");
            return;
        }
        if (operands.Remove(o))
        {
            Highlight(o, false);
            Refresh();
            RhinoApp.WriteLine($"{command}: removed {Label(o)}. {Summary()}");
        }
        else
        {
            operands.Add(o);
            Highlight(o, true);
            RhinoApp.WriteLine($"{command}: added {Label(o)}{(difference ? operands.Count == 1 ? " as the base" : " as a cutter" : "")}. {Summary()}");
        }
        Refresh();
        doc.Views.Redraw();
    }

    void Highlight(FrepOperand o, bool on)
    {
        if (!on)
        {
            FrepSelection.DeselectRoot(doc, o);
            return;
        }
        if (FrepSelection.Structure(doc).Roots.Contains(o)) FrepSelection.SelectRoot(doc, o, add: true);
        else if (o.IsNode) UiController.SetSelectedNodes(doc, UiController.SelectedNodes(doc).Append(o.NodeId));
        else doc.Objects.Select(o.ObjectId, true, true);
    }

    void Refresh()
    {
        labels = UiController.TreeLabels(doc);
        marks = [];
        marksBox = BoundingBox.Empty;
        for (int i = 0; i < operands.Count; i++)
        {
            var o = operands[i];
            if (Bounds(o) is not { IsValid: true } b) continue;
            bool isBase = difference && i == 0;
            string role = isBase ? "Base" : difference ? $"Cutter {i}" : $"{i + 1}";
            marks.Add((b.Center, $"{role}: {Label(o)}", isBase ? BaseColor : OperandColor));
            marksBox.Union(b);
        }
    }

    string Label(FrepOperand o) =>
        (labels.Count > 0 ? labels : labels = UiController.TreeLabels(doc)).TryGetValue(UiController.TreeKey(o), out var l) ? l.Label : o.IsNode ? FrepTree.NodeName(o.NodeId) : "shape";

    string Names(IEnumerable<FrepOperand> list)
    {
        var names = list.Select(Label).ToList();
        return names.Count <= 4 ? string.Join(", ", names) : string.Join(", ", names.Take(3)) + $" and {names.Count - 3} more";
    }

    string Summary()
    {
        if (!difference) return $"{operands.Count} to {verb}: {(operands.Count == 0 ? "none" : Names(operands))}.";
        if (operands.Count == 0) return "No base yet.";
        var cutters = operands.Skip(1).ToList();
        return $"Base {Label(operands[0])}, {cutters.Count} cutter{(cutters.Count == 1 ? "" : "s")}{(cutters.Count > 0 ? ": " + Names(cutters) : "")}.";
    }

    string Prompt()
    {
        const string how = "click in a view or the Freppuccino panel, or type a node name";
        if (!difference) return $"Objects or groups to {verb} ({operands.Count}: {(operands.Count == 0 ? "none" : Names(operands))}; {how}; Enter when done)";
        if (operands.Count == 0) return $"Base object or group ({how})";
        var cutters = operands.Skip(1).ToList();
        return $"{Label(operands[0])} minus {cutters.Count} cutter{(cutters.Count == 1 ? "" : "s")}{(cutters.Count > 0 ? " (" + Names(cutters) + ")" : "")}: objects or groups to subtract ({how}; Enter when done)";
    }

    BoundingBox Bounds(FrepOperand o)
    {
        var box = BoundingBox.Empty;
        var all = FrepSelection.Structure(doc).Instances;
        var instances = all
            .Where(i => i.Root == o || (o.IsNode && i.Path.Contains(o.NodeId)) || (!o.IsNode && i.Object == o.ObjectId && i.Path.Length == 0));
        foreach (var i in instances)
        {
            if (doc.Objects.FindId(i.Object)?.Geometry is not { } g) continue;
            if (all.FirstOrDefault(p => p.Object == i.Object) is not { } primary || !primary.T.TryGetInverse(out var inverse)) continue;
            var b = g.GetBoundingBox(true);
            var relative = i.T * inverse;
            if (!relative.IsIdentity) b.Transform(relative);
            box.Union(b);
        }
        if (!box.IsValid && !o.IsNode && doc.Objects.FindId(o.ObjectId)?.Geometry is { } own) box = own.GetBoundingBox(true);
        return box;
    }

    sealed class Dots(FrepOperandPick pick) : DisplayConduit
    {
        protected override void CalculateBoundingBox(CalculateBoundingBoxEventArgs e)
        {
            if (pick.marksBox.IsValid) e.IncludeBoundingBox(pick.marksBox);
        }

        protected override void DrawForeground(DrawEventArgs e)
        {
            foreach (var (at, text, color) in pick.marks) e.Display.DrawDot(at, text, color, Color.White);
        }
    }
}
