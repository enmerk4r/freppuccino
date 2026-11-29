using Freppuccino.Csg;
using Freppuccino.Sdf;
using Rhino;
using Rhino.DocObjects;
using Rhino.Geometry;

namespace Freppuccino.Scene;

public static class FrepUnwrap
{
    public sealed record Plan(FrepTree Tree, List<(Guid Id, ObjectAttributes Attributes)> Attributes);

    public static Plan? Excise(RhinoDoc doc, FrepTree tree, IReadOnlySet<int> dropNodes, IReadOnlySet<Guid> dropObjects, out string? reason)
    {
        reason = null;
        var nodes = tree.Nodes.ToDictionary(n => n.Id);
        var rows = tree.Nodes.SelectMany(n => n.Operands.Select(o => (Parent: n.Id, Child: o))).ToList();
        var pushes = new Dictionary<FrepOperand, Transform>();
        string? conflict = null;

        void Push(FrepNode n, Transform outer, HashSet<int> stack)
        {
            if (!stack.Add(n.Id)) return;
            var m = outer * n.M;
            foreach (var o in n.Operands.Distinct())
            {
                if (o.IsNode && dropNodes.Contains(o.NodeId))
                {
                    if (nodes.TryGetValue(o.NodeId, out var child)) Push(child, m, stack);
                    continue;
                }
                if (!o.IsNode && dropObjects.Contains(o.ObjectId)) continue;
                if (pushes.TryGetValue(o, out var seen))
                {
                    if (!Selection.FrepInstances.Same(seen, m)) conflict ??= Describe(doc, o);
                    continue;
                }
                pushes[o] = m;
            }
            stack.Remove(n.Id);
        }

        foreach (var id in dropNodes)
        {
            var parents = rows.Where(r => r.Child == FrepOperand.Node(id)).ToList();
            if (nodes.TryGetValue(id, out var n) && (parents.Count == 0 || parents.Any(r => !dropNodes.Contains(r.Parent))))
                Push(n, Transform.Identity, []);
        }

        if (conflict != null)
        {
            reason = $"{conflict} is reached through placements that differ, so it would shift in the model";
            return null;
        }

        var next = tree;
        var attributes = new List<(Guid, ObjectAttributes)>();
        foreach (var (o, m) in pushes)
        {
            if (Placement.IsIdentity(m)) continue;
            if (rows.Any(r => r.Child == o && !dropNodes.Contains(r.Parent)))
            {
                reason = $"{Describe(doc, o)} is also used elsewhere, so it would shift in the model";
                return null;
            }
            if (o.IsNode)
            {
                if (!nodes.TryGetValue(o.NodeId, out var child)) continue;
                var placed = m * child.M;
                if (!Placement.IsUsable(placed))
                {
                    reason = $"{child.Name} can't take the removed placement";
                    return null;
                }
                next = next.WithM(o.NodeId, placed);
            }
            else
            {
                if (doc.Objects.FindId(o.ObjectId) is not { IsDeleted: false } obj) continue;
                var updated = obj.Attributes.Duplicate();
                if (!SdfTransforms.TryApply(updated, m, out var why))
                {
                    reason = $"{Describe(doc, o)}: {why}";
                    return null;
                }
                attributes.Add((o.ObjectId, updated));
            }
        }
        return new Plan(next.Excise(dropNodes, dropObjects), attributes);
    }

    public static void Apply(RhinoDoc doc, Plan plan, string description)
    {
        foreach (var (id, attributes) in plan.Attributes)
            doc.Objects.ModifyAttributes(id, attributes, true);
        if (!ReferenceEquals(plan.Tree, FrepTrees.Get(doc))) FrepTrees.Set(doc, plan.Tree, description);
    }

    static string Describe(RhinoDoc doc, FrepOperand o) =>
        o.IsNode ? FrepTree.NodeName(o.NodeId)
        : doc.Objects.FindId(o.ObjectId)?.Attributes.Name is { Length: > 0 } name ? name : "a shape";
}
