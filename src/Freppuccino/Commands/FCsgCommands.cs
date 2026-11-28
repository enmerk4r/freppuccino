using System.Runtime.InteropServices;
using Freppuccino.Csg;
using Freppuccino.Sdf;
using Freppuccino.Ui;
using Rhino;
using Rhino.Commands;
using Rhino.DocObjects;
using Rhino.Input;
using Rhino.Input.Custom;

namespace Freppuccino.Commands;

[Guid("3f6b1c2e-8a47-4d19-b5e3-7c0a9d2f4e61")]
public class FUnionCommand : FCsgCommand
{
    public override string EnglishName => "FUnion";
    protected override FrepOp Op => FrepOp.Union;
}

[Guid("a2d84e7b-1c35-4f9a-8e60-5b7d3c1a9f82")]
public class FIntersectCommand : FCsgCommand
{
    public override string EnglishName => "FIntersect";
    protected override FrepOp Op => FrepOp.Intersect;
}

/// Base − (cutters...), each cutter smooth-subtracted in turn with the same k.
[Guid("c7e95a1d-4b28-4e3f-9d71-6a8b2e5c0f13")]
public class FDifferenceCommand : FCsgCommand
{
    public override string EnglishName => "FDifference";
    protected override FrepOp Op => FrepOp.Difference;
}

/// Creates a CSG node. Operands: F-rep roots clicked in a view or the Freppuccino panel, or existing nodes typed by name ("N3").
/// Union/Intersect also take preselection: selected F-reps + nodes selected in the panel.
public abstract class FCsgCommand : FrepNodeCommand
{
    protected abstract FrepOp Op { get; }
    double lastK; // per command, remembered between runs

    protected override Result RunCommand(RhinoDoc doc, RunMode mode)
    {
        var k = new OptionDouble(lastK, 0, double.MaxValue);
        var operands = new List<FrepOperand>();
        if (Op != FrepOp.Difference)
        {
            var nodes = UiController.SelectedNodes(doc).Select(FrepOperand.Node).ToList();
            var preselected = Selection.FrepSelection.Roots(doc)
                .Concat(nodes.Count > 0 ? nodes : Selection.FrepSelection.Leaves(doc).Select(l => l.Root));
            foreach (var o in preselected)
                if (!operands.Contains(o)) operands.Add(o);
            UiController.TakeSelectedNodes(doc);
        }
        var rc = Result.Success;
        if (Op == FrepOp.Difference || operands.Count < 2)
        {
            BeginPicking();
            try { rc = FrepOperandPick.Run(doc, EnglishName, Op == FrepOp.Union ? "union" : "intersect", Op == FrepOp.Difference, k, operands); }
            finally { EndPicking(); }
        }
        if (rc != Result.Success) return rc;

        if (operands.Count < 2)
        {
            RhinoApp.WriteLine($"{EnglishName}: need at least 2 operands, got {operands.Count}.");
            return Result.Failure;
        }

        lastK = k.CurrentValue;
        var (tree, node) = FrepTrees.Get(doc).Add(Op, lastK, operands);
        FrepTrees.Set(doc, tree, EnglishName);
        doc.Objects.UnselectAll();
        RhinoApp.WriteLine($"{EnglishName}: created {node.Name}.");
        return Result.Success;
    }
}

/// Shared operand picking for commands that create tree nodes.
public abstract class FrepNodeCommand : Command
{
    /// True while one of these commands waits for operands; the panel only sends row clicks then.
    public static bool Picking { get; private set; }
    protected static void BeginPicking() => Picking = true;
    protected static void EndPicking() => Picking = false;

    protected static bool IsSdf(RhinoObject? o) => o != null && SdfUserText.ReadType(o.Attributes) != null;

    /// Appends picks to <paramref name="into"/> (deduped). Node names may be typed/clicked repeatedly; picking objects or Enter ends.
    protected static Result Pick(RhinoDoc doc, string prompt, bool many, bool preselect, Action<GetObject> options, List<FrepOperand> into)
    {
        var tree = FrepTrees.Get(doc);
        var go = new GetObject();
        go.SetCommandPrompt(prompt + " (type or click a node name)");
        go.SetCustomGeometryFilter((o, _, _) => IsSdf(o));
        go.AcceptString(true);
        go.AcceptNothing(many);
        go.EnablePreSelect(preselect, true);
        go.EnableClearObjectsOnEntry(false);
        go.EnableUnselectObjectsOnExit(false);
        go.DeselectAllBeforePostSelect = false;
        options(go);

        void Add(FrepOperand o)
        {
            if (into.Contains(o)) RhinoApp.WriteLine("Already added.");
            else into.Add(o);
        }

        while (true)
        {
            switch (many ? go.GetMultiple(1, 0) : go.Get())
            {
                case GetResult.Option:
                    continue;
                case GetResult.String:
                    var text = go.StringResult();
                    if (!FrepTree.TryParseName(text, out var id) || tree.Find(id) == null)
                    {
                        RhinoApp.WriteLine($"No node \"{text}\".");
                        continue;
                    }
                    Add(FrepOperand.Node(id));
                    RhinoApp.WriteLine($"Added {FrepTree.NodeName(id)}.");
                    if (!many) return Result.Success;
                    continue;
                case GetResult.Object:
                    for (int i = 0; i < go.ObjectCount; i++) Add(FrepOperand.Object(go.Object(i).ObjectId));
                    return Result.Success;
                case GetResult.Nothing:
                    return Result.Success;
                default:
                    return go.CommandResult();
            }
        }
    }
}
