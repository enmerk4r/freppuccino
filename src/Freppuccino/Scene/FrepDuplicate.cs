using System.Runtime.InteropServices;
using Freppuccino.Csg;
using Freppuccino.Sdf;
using Freppuccino.Selection;
using Rhino;
using Rhino.Commands;
using Rhino.DocObjects;
using Rhino.Geometry;

namespace Freppuccino.Scene;

public sealed record FrepFragmentItem(FrepOperand Operand, int? Parent, FrepMode Mode);

public sealed class FrepFragment
{
    public required FrepTree Tree { get; init; }
    public required List<FrepFragmentItem> Items { get; init; }
    public required Dictionary<Guid, (GeometryBase Geometry, ObjectAttributes Attributes)> Objects { get; init; }
    public required List<string> Fingerprints { get; init; }
}

public static class FrepDuplicate
{
    static FrepFragment? clipboard;
    static uint clipboardSequence;
    static bool pasting;
    static readonly List<Guid> pasted = [];
    static readonly List<(uint Doc, string Fingerprint, Guid Source, int Parent, FrepMode Mode)> leafCopies = [];
    static readonly List<(uint Doc, FrepOperand Operand)> reselect = [];
    sealed record NodeCopy(uint Doc, int Node, int? Parent, FrepMode Mode, List<(string Fingerprint, Guid Source)> Waiting, Dictionary<Guid, Guid> Copies, Dictionary<Guid, Guid> Refs);
    static readonly List<NodeCopy> nodeCopies = [];

    public static void Install()
    {
        Command.BeginCommand += OnBeginCommand;
        Command.EndCommand += OnEndCommand;
        RhinoDoc.AddRhinoObject += OnAddRhinoObject;
        RhinoApp.Idle += OnIdle;
    }

    static bool IsCopy(string name) => name is "CopyToClipboard" or "Cut" or "CutToClipboard";

    static void OnBeginCommand(object? sender, CommandEventArgs e)
    {
        if (e.Document is not { } doc) return;
        if (IsCopy(e.CommandEnglishName))
        {
            clipboard = CaptureSelection(doc);
            return;
        }
        if (e.CommandEnglishName == "Paste")
        {
            pasting = clipboard != null;
            pasted.Clear();
        }
    }

    static void OnEndCommand(object? sender, CommandEventArgs e)
    {
        leafCopies.Clear();
        nodeCopies.Clear();
        if (e.Document is not { } doc) return;
        if (IsCopy(e.CommandEnglishName))
        {
            if (e.CommandResult == Result.Success && clipboard != null) clipboardSequence = ClipboardSequence();
            else clipboard = null;
            return;
        }
        if (e.CommandEnglishName != "Paste" || !pasting) return;
        pasting = false;
        if (clipboard is not { } fragment || e.CommandResult != Result.Success) return;
        if (ClipboardSequence() != clipboardSequence)
        {
            clipboard = null;
            return;
        }
        var frep = pasted.Select(id => doc.Objects.FindId(id)).Where(o => o is { IsDeleted: false } && SdfUserText.ReadType(o.Attributes) != null).ToList();
        var got = frep.Select(o => SdfTransformWatcher.Fingerprint(o!.Attributes)).Order(StringComparer.Ordinal);
        if (!got.SequenceEqual(fragment.Fingerprints.Order(StringComparer.Ordinal), StringComparer.Ordinal)) return;
        uint record = doc.UndoRecordingIsActive ? 0 : doc.BeginUndoRecord("Paste F-reps");
        try
        {
            foreach (var o in frep) doc.Objects.Delete(o!.Id, true);
            var made = Instantiate(doc, fragment, Transform.Identity, "Paste");
            Select(doc, made);
        }
        finally
        {
            if (record != 0) doc.EndUndoRecord(record);
        }
        doc.Views.Redraw();
    }

    static void OnAddRhinoObject(object? sender, RhinoObjectEventArgs e)
    {
        if (e.TheObject is not { } obj || obj.Document is not { } doc) return;
        if (pasting) pasted.Add(obj.Id);
        if ((leafCopies.Count == 0 && nodeCopies.Count == 0) || doc.UndoActive || doc.RedoActive || SdfUserText.ReadType(obj.Attributes) == null) return;
        var fingerprint = SdfTransformWatcher.Fingerprint(obj.Attributes);
        if (AdoptNodeCopy(doc, obj.Id, fingerprint)) return;
        int i = leafCopies.FindIndex(c => c.Doc == doc.RuntimeSerialNumber && c.Fingerprint == fingerprint && c.Source != obj.Id);
        if (i < 0) return;
        var (_, _, source, parent, mode) = leafCopies[i];
        leafCopies.RemoveAt(i);
        var tree = FrepTrees.Get(doc);
        if (tree.Find(parent) is not { } p) return;
        int at = p.Operands.IndexOf(FrepOperand.Object(source));
        try { FrepTrees.Set(doc, tree.AddOperand(parent, FrepOperand.Object(obj.Id), at < 0 ? null : at + 1, mode), "Copy"); }
        catch (ArgumentException ex) { RhinoApp.WriteLine($"Freppuccino: the copy stays at the top level: {ex.Message}"); }
    }

    static bool AdoptNodeCopy(RhinoDoc doc, Guid copy, string fingerprint)
    {
        foreach (var pending in nodeCopies)
        {
            if (pending.Doc != doc.RuntimeSerialNumber) continue;
            int i = pending.Waiting.FindIndex(w => w.Fingerprint == fingerprint && w.Source != copy);
            if (i < 0) continue;
            pending.Copies[pending.Waiting[i].Source] = copy;
            pending.Waiting.RemoveAt(i);
            if (pending.Waiting.Count > 0) return true;
            nodeCopies.Remove(pending);
            var tree = FrepTrees.Get(doc);
            if (tree.Find(pending.Node) == null) return true;
            var (next, id) = tree.CloneFrom(tree, pending.Node, g => pending.Copies.GetValueOrDefault(g, g), r => pending.Refs.GetValueOrDefault(r, r), l => l + " copy");
            if (pending.Parent is { } parent && next.Find(parent) is { } p)
            {
                int at = p.Operands.IndexOf(FrepOperand.Node(pending.Node));
                try { next = next.AddOperand(parent, FrepOperand.Node(id), at < 0 ? null : at + 1, pending.Mode); }
                catch (ArgumentException ex) { RhinoApp.WriteLine($"Freppuccino: the copy stays at the top level: {ex.Message}"); }
            }
            FrepTrees.Set(doc, next, "Copy group");
            reselect.Add((doc.RuntimeSerialNumber, FrepOperand.Node(id)));
            return true;
        }
        return false;
    }

    static void OnIdle(object? sender, EventArgs e)
    {
        leafCopies.Clear();
        nodeCopies.Clear();
        if (reselect.Count == 0 || Command.InCommand()) return;
        var items = reselect.ToList();
        reselect.Clear();
        foreach (var group in items.GroupBy(r => r.Doc))
            if (RhinoDoc.FromRuntimeSerialNumber(group.Key) is { } doc) Select(doc, [.. group.Select(r => r.Operand)]);
    }

    public static void TransformCopy(RhinoDoc doc, RhinoObject[] objects, Transform x)
    {
        var tree = FrepTrees.Get(doc);
        var roots = objects.Select(FrepCarriers.NodeOf).OfType<int>().Where(id => tree.Find(id) != null).Distinct().ToList();
        if (roots.Count > 0)
        {
            var fragment = Capture(doc, [.. roots.Select(r => new FrepFragmentItem(FrepOperand.Node(r), null, FrepMode.Add))]);
            var made = Instantiate(doc, fragment, x, "Copy blend");
            reselect.AddRange(made.Select(m => (doc.RuntimeSerialNumber, m)));
        }
        var covered = roots.Count == 0 ? [] : FrepSelection.Structure(doc).Instances
            .Where(i => i.Root.IsNode && roots.Contains(i.Root.NodeId)).Select(i => i.Object).ToHashSet();
        var moving = objects.Where(o => SdfUserText.ReadType(o.Attributes) != null && !covered.Contains(o.Id)).ToDictionary(o => o.Id);
        var claimed = new HashSet<int>();
        var selectedNodes = Ui.UiController.SelectedNodes(doc);
        foreach (var n in selectedNodes)
        {
            if (roots.Contains(n) || tree.Find(n) == null || selectedNodes.Any(m => m != n && tree.IsDescendant(n, m))) continue;
            var leaves = new HashSet<Guid>();
            var inside = new HashSet<int>();
            var refs = new HashSet<Guid>();
            void Walk(int id)
            {
                if (!inside.Add(id) || tree.Find(id) is not { } m) return;
                if (m.Ref != Guid.Empty) refs.Add(m.Ref);
                foreach (var o in m.Operands)
                    if (o.IsNode) Walk(o.NodeId);
                    else leaves.Add(o.ObjectId);
            }
            Walk(n);
            if (leaves.Count == 0 || !leaves.All(moving.ContainsKey) || claimed.Overlaps(inside)) continue;
            claimed.UnionWith(inside);
            var parent = tree.Nodes.FirstOrDefault(p => p.Operands.Contains(FrepOperand.Node(n)));
            var refCopies = new Dictionary<Guid, Guid>();
            foreach (var r in refs)
            {
                if (doc.Objects.FindId(r) is not { IsDeleted: false } ro) continue;
                var geometry = Placement.Mapped(ro.Geometry, x) ?? ro.Geometry.Duplicate();
                var made = doc.Objects.Add(geometry, ro.Attributes.Duplicate());
                if (made != Guid.Empty) refCopies[r] = made;
            }
            nodeCopies.Add(new NodeCopy(doc.RuntimeSerialNumber, n, parent?.Id, parent?.ModeOf(FrepOperand.Node(n)) ?? FrepMode.Add,
                [.. leaves.Select(l => (SdfTransformWatcher.Fingerprint(moving[l].Attributes), l))], [], refCopies));
            foreach (var l in leaves) covered.Add(l);
        }
        foreach (var o in objects)
        {
            if (SdfUserText.ReadType(o.Attributes) == null || covered.Contains(o.Id)) continue;
            if (FrepSelection.InstanceOf(doc, o.Id) is not { Path.Length: > 0 } inst || tree.Find(inst.Path[^1]) is not { } parent) continue;
            leafCopies.Add((doc.RuntimeSerialNumber, SdfTransformWatcher.Fingerprint(o.Attributes), o.Id, parent.Id, parent.ModeOf(FrepOperand.Object(o.Id)) ?? FrepMode.Add));
        }
    }

    public static FrepFragment? CaptureSelection(RhinoDoc doc)
    {
        var tree = FrepTrees.Get(doc);
        var roots = FrepSelection.Roots(doc);
        var nodes = Ui.UiController.SelectedNodes(doc).Select(FrepOperand.Node).Where(n => !roots.Contains(n) && tree.Find(n.NodeId) != null).ToList();
        var coveredNodes = new HashSet<int>();
        var coveredObjects = new HashSet<Guid>();
        void Cover(int id)
        {
            if (tree.Find(id) is not { } n) return;
            foreach (var o in n.Operands)
                if (!o.IsNode) coveredObjects.Add(o.ObjectId);
                else if (coveredNodes.Add(o.NodeId)) Cover(o.NodeId);
        }
        foreach (var r in roots)
            if (r.IsNode) Cover(r.NodeId);
            else coveredObjects.Add(r.ObjectId);
        foreach (var n in nodes) Cover(n.NodeId);
        var items = roots.Select(r => new FrepFragmentItem(r, null, FrepMode.Add)).ToList();
        foreach (var n in nodes)
        {
            if (coveredNodes.Contains(n.NodeId)) continue;
            var parent = tree.Nodes.FirstOrDefault(p => p.Operands.Contains(n));
            items.Add(new FrepFragmentItem(n, parent?.Id, parent?.ModeOf(n) ?? FrepMode.Add));
        }
        var seen = new HashSet<Guid>();
        foreach (var leaf in FrepSelection.Leaves(doc))
        {
            if (roots.Contains(leaf.Root) || coveredObjects.Contains(leaf.Object) || !seen.Add(leaf.Object)) continue;
            int? parent = leaf.Path.Length > 0 ? leaf.Path[^1] : null;
            var mode = parent is { } p && tree.Find(p) is { } n ? n.ModeOf(FrepOperand.Object(leaf.Object)) ?? FrepMode.Add : FrepMode.Add;
            items.Add(new FrepFragmentItem(FrepOperand.Object(leaf.Object), parent, mode));
        }
        if (items.Count == 0) return null;
        var fragment = Capture(doc, items);
        fragment.Fingerprints.AddRange(doc.Objects.GetSelectedObjects(false, false)
            .Where(o => SdfUserText.ReadType(o.Attributes) != null).Select(o => SdfTransformWatcher.Fingerprint(o.Attributes)));
        return fragment;
    }

    public static FrepFragment Capture(RhinoDoc doc, List<FrepFragmentItem> items)
    {
        var tree = FrepTrees.Get(doc);
        var objects = new Dictionary<Guid, (GeometryBase, ObjectAttributes)>();
        void Keep(Guid id)
        {
            if (id == Guid.Empty || objects.ContainsKey(id) || doc.Objects.FindId(id) is not { IsDeleted: false } o) return;
            objects[id] = (o.Geometry.Duplicate(), o.Attributes.Duplicate());
        }
        var visited = new HashSet<int>();
        void Walk(int id)
        {
            if (!visited.Add(id) || tree.Find(id) is not { } n) return;
            Keep(n.Ref);
            foreach (var o in n.Operands)
                if (o.IsNode) Walk(o.NodeId);
                else Keep(o.ObjectId);
        }
        foreach (var item in items)
            if (item.Operand.IsNode) Walk(item.Operand.NodeId);
            else Keep(item.Operand.ObjectId);
        return new FrepFragment { Tree = tree, Items = items, Objects = objects, Fingerprints = [] };
    }

    public static List<FrepOperand> Instantiate(RhinoDoc doc, FrepFragment fragment, Transform x, string description)
    {
        var made = new List<FrepOperand>();
        var map = new Dictionary<Guid, Guid>();
        Guid Make(Guid source, bool moved, bool rename)
        {
            if (map.TryGetValue(source, out var done)) return done;
            if (!fragment.Objects.TryGetValue(source, out var stored)) return source;
            var geometry = moved && !x.IsIdentity ? Placement.Mapped(stored.Geometry, x) ?? stored.Geometry.Duplicate() : stored.Geometry.Duplicate();
            var attributes = stored.Attributes.Duplicate();
            if (moved && !x.IsIdentity && SdfUserText.ReadType(attributes) == null)
            {
                Placement.ReadApplied(attributes, out var applied);
                Placement.WriteApplied(attributes, x * applied);
            }
            if (rename && !string.IsNullOrWhiteSpace(attributes.Name)) attributes.Name += " copy";
            var id = doc.Objects.Add(geometry, attributes);
            return map[source] = id;
        }

        uint record = doc.UndoRecordingIsActive ? 0 : doc.BeginUndoRecord(description);
        try
        {
            var tree = FrepTrees.Get(doc);
            foreach (var item in fragment.Items)
            {
                FrepOperand result;
                if (item.Operand.IsNode)
                {
                    if (fragment.Tree.Find(item.Operand.NodeId) == null) continue;
                    var (next, id) = tree.CloneFrom(fragment.Tree, item.Operand.NodeId, g => Make(g, true, false), g => Make(g, true, false), l => l + " copy");
                    if (!x.IsIdentity && next.Find(id) is { } clone && Placement.IsUsable(x * clone.M)) next = next.WithM(id, x * clone.M);
                    tree = next;
                    result = FrepOperand.Node(id);
                }
                else
                {
                    var id = Make(item.Operand.ObjectId, false, true);
                    if (id == item.Operand.ObjectId) continue;
                    result = FrepOperand.Object(id);
                }
                if (item.Parent is { } parent && tree.Find(parent) is { } p && !tree.IsReferenced(result))
                {
                    int at = p.Operands.IndexOf(item.Operand);
                    try { tree = tree.AddOperand(parent, result, at < 0 ? null : at + 1, item.Mode); }
                    catch (ArgumentException ex) { RhinoApp.WriteLine($"Freppuccino: the copy stays at the top level: {ex.Message}"); }
                }
                made.Add(result);
            }
            FrepTrees.Set(doc, tree, description);
        }
        finally
        {
            if (record != 0) doc.EndUndoRecord(record);
        }
        return made;
    }

    public static void Select(RhinoDoc doc, List<FrepOperand> operands)
    {
        if (operands.Count == 0) return;
        FrepSelection.Clear(doc);
        doc.Objects.UnselectAll();
        var roots = FrepSelection.Structure(doc).Roots;
        var tree = FrepTrees.Get(doc);
        using var scope = FrepSelection.Explicit();
        foreach (var o in operands)
        {
            if (roots.Contains(o)) FrepSelection.SelectRoot(doc, o, add: true);
            else if (o.IsNode)
            {
                Ui.UiController.SetSelectedNodes(doc, Ui.UiController.SelectedNodes(doc).Append(o.NodeId));
                var seen = new HashSet<int>();
                void Leaves(int id)
                {
                    if (!seen.Add(id) || tree.Find(id) is not { } n) return;
                    foreach (var c in n.Operands)
                        if (c.IsNode) Leaves(c.NodeId);
                        else doc.Objects.Select(c.ObjectId, true, true);
                }
                Leaves(o.NodeId);
            }
            else doc.Objects.Select(o.ObjectId, true, true);
        }
        FrepSelection.RefreshGumball();
        doc.Views.Redraw();
    }

    [DllImport("user32.dll")]
    static extern uint GetClipboardSequenceNumber();

    static uint ClipboardSequence() => OperatingSystem.IsWindows() ? GetClipboardSequenceNumber() : 0;
}
