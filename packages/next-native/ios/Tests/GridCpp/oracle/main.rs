// The oracle of the C++ grid port (ios/Vendor/yoga/yoga/nngrid): real Taffy v0.15.1 on the same packed inputs.
// stdin: one case per line, whitespace-separated numbers (NaN allowed): the container's floats (count first), the item
// count, then per item NN_GRID_ITEM_FLOATS (48) style floats + 3 content floats (min-content width, max-content width,
// line height of a mock text leaf). stdout: per case "ok" + content width, height and x y w h per item (unrounded), or
// "skip <why>" for inputs Taffy cannot take. The C++ harness (harness.cpp) runs the same leaf model, ported from
// Taffy's compute_leaf_layout. Built by run-oracle.sh.
use std::io::{self, BufRead, Write};
use taffy::prelude::*;
use taffy::style::{AlignContent, AlignContentKeyword, AlignItemsKeyword, AlignmentSafety, GridTemplateRepetition, Overflow, RepetitionCount};
use taffy::{geometry::Point, MaxTrackSizingFunction, MinTrackSizingFunction};

struct Leaf { min_w: f32, max_w: f32, line: f32 }

fn content(leaf: &Leaf, known: Size<Option<f32>>, avail: Size<AvailableSpace>) -> Size<f32> {
    let w = known.width.unwrap_or(match avail.width {
        AvailableSpace::MinContent => leaf.min_w,
        AvailableSpace::MaxContent => leaf.max_w,
        AvailableSpace::Definite(x) => leaf.max_w.min(leaf.min_w.max(x)),
    });
    let h = known.height.unwrap_or_else(|| {
        if leaf.max_w <= 0.0 { return 0.0; }
        let per = w.max(leaf.min_w);
        let lines = if per <= 0.0 { leaf.max_w.ceil() } else { (leaf.max_w / per).ceil() };
        lines * leaf.line
    });
    Size { width: w, height: h }
}

struct R<'a> { v: &'a [f32], i: usize }
impl<'a> R<'a> {
    fn next(&mut self) -> Option<f32> { let x = self.v.get(self.i).copied(); self.i += 1; x }
}

fn ival(f: f32) -> i32 { if f.is_finite() { f as i32 } else { 0 } }
fn fin(f: f32) -> f32 { if f.is_finite() { f } else { 0.0 } }
fn nonneg(tag: i32, v: f32) -> f32 { let v = fin(v); if matches!(tag, 1 | 2 | 3 | 6 | 7) { v.max(0.0) } else { v } }
fn clampv(tag: i32, v: f32) -> f32 { if matches!(tag, 1 | 6) { v.min(1e7) } else if matches!(tag, 2 | 3 | 7) { v.min(1e5) } else { v } }
fn tagv(t: f32, v: f32) -> (i32, f32) { let mut t = ival(t); if !(0..=8).contains(&t) { t = 0; } (t, clampv(t, nonneg(t, v))) }

fn min_fn(t: f32, v: f32) -> MinTrackSizingFunction {
    match tagv(t, v) {
        (1, v) => MinTrackSizingFunction::length(v),
        (2, v) => MinTrackSizingFunction::percent(v),
        (4, _) => MinTrackSizingFunction::min_content(),
        (5, _) => MinTrackSizingFunction::max_content(),
        _ => MinTrackSizingFunction::auto(),
    }
}
fn max_fn(t: f32, v: f32) -> MaxTrackSizingFunction {
    match tagv(t, v) {
        (1, v) => MaxTrackSizingFunction::length(v),
        (2, v) => MaxTrackSizingFunction::percent(v),
        (3, v) => MaxTrackSizingFunction::fr(v),
        (4, _) => MaxTrackSizingFunction::min_content(),
        (5, _) => MaxTrackSizingFunction::max_content(),
        (6, v) => MaxTrackSizingFunction::fit_content_px(v),
        (7, v) => MaxTrackSizingFunction::fit_content_percent(v),
        _ => MaxTrackSizingFunction::auto(),
    }
}
fn track(r: &mut R) -> Option<TrackSizingFunction> {
    let (a, b, c, d) = (r.next()?, r.next()?, r.next()?, r.next()?);
    Some(TrackSizingFunction { min: min_fn(a, b), max: max_fn(c, d) })
}
fn template(r: &mut R, singles: bool) -> Option<Vec<GridTemplateComponent<String>>> {
    let n = r.next()?;
    if !n.is_finite() || n < 0.0 || n > 100000.0 { return None; }
    let mut out = vec![];
    for _ in 0..(n as usize) {
        let kind = ival(r.next()?);
        if kind == 0 { out.push(GridTemplateComponent::Single(track(r)?)); }
        else if (kind == 1 || kind == 2) && !singles {
            let k = r.next()?;
            if !k.is_finite() || k < 0.0 || k > 100000.0 { return None; }
            let mut tracks = vec![];
            for _ in 0..(k as usize) { tracks.push(track(r)?); }
            let count = if kind == 1 { RepetitionCount::AutoFill } else { RepetitionCount::AutoFit };
            out.push(GridTemplateComponent::Repeat(GridTemplateRepetition { count, tracks, line_names: vec![] }));
        } else { return None; }
    }
    Some(out)
}
fn len_pct(t: f32, v: f32) -> LengthPercentage {
    match tagv(t, v) { (2, v) => LengthPercentage::percent(v), (1, v) => LengthPercentage::length(v), _ => LengthPercentage::length(0.0) }
}
fn dim(t: f32, v: f32) -> Dimension { match tagv(t, v) { (1, v) => Dimension::length(v), (2, v) => Dimension::percent(v), _ => Dimension::auto() } }
fn lpa_max(t: f32, v: f32) -> LengthPercentageAuto {
    match tagv(t, v) { (1, v) => LengthPercentageAuto::length(v), (2, v) => LengthPercentageAuto::percent(v), _ => LengthPercentageAuto::auto() }
}
fn margin(t: f32, v: f32) -> LengthPercentageAuto {
    let mut t = ival(t); if !(0..=8).contains(&t) { t = 0; }
    let v = clampv(t, fin(v));
    match t { 0 => LengthPercentageAuto::auto(), 2 => LengthPercentageAuto::percent(v), 1 => LengthPercentageAuto::length(v), _ => LengthPercentageAuto::length(0.0) }
}
fn safety(v: i32) -> AlignmentSafety { if v & 16 != 0 { AlignmentSafety::Safe } else { AlignmentSafety::Default } }
fn content_align(f: f32) -> AlignContent {
    let v = ival(f); let mut k = v & 15; if !(0..=9).contains(&k) { k = 0; }
    let keyword = match k { 1 => AlignContentKeyword::Start, 2 => AlignContentKeyword::End, 3 => AlignContentKeyword::FlexStart,
        4 => AlignContentKeyword::FlexEnd, 5 => AlignContentKeyword::Center, 6 => AlignContentKeyword::Stretch,
        7 => AlignContentKeyword::SpaceBetween, 8 => AlignContentKeyword::SpaceAround, 9 => AlignContentKeyword::SpaceEvenly,
        _ => AlignContentKeyword::Normal };
    AlignContent { keyword, safety: safety(v) }
}
fn item_align(f: f32) -> AlignItems {
    let v = ival(f); let mut k = v & 15; if !(0..=9).contains(&k) { k = 0; }
    let keyword = match k { 1 => AlignItemsKeyword::Start, 2 => AlignItemsKeyword::End, 3 => AlignItemsKeyword::FlexStart,
        4 => AlignItemsKeyword::FlexEnd, 5 => AlignItemsKeyword::Center, 6 => AlignItemsKeyword::Stretch,
        7 => AlignItemsKeyword::Baseline, 8 => AlignItemsKeyword::SelfStart, 9 => AlignItemsKeyword::SelfEnd,
        _ => AlignItemsKeyword::Normal };
    AlignItems { keyword, safety: safety(v) }
}
fn placement(kind: f32, value: f32) -> GridPlacement<String> {
    let v = if value.is_finite() { value.clamp(-32768.0, 32767.0) as i32 } else { 0 };
    match ival(kind) {
        2 => GridPlacement::Span(v.clamp(1, 10000) as u16),
        1 if v != 0 => GridPlacement::Line((v as i16).into()),
        _ => GridPlacement::Auto,
    }
}
fn opt(v: f32) -> Option<f32> { if v.is_finite() { Some(v.clamp(0.0, 1e7)) } else { None } }
fn avail(v: f32) -> AvailableSpace {
    if !v.is_finite() { AvailableSpace::MaxContent } else if v >= 0.0 { AvailableSpace::Definite(v.min(1e7)) }
    else if v > -1.5 { AvailableSpace::MinContent } else { AvailableSpace::MaxContent }
}
fn overflow(f: f32) -> Overflow { match ival(f) { 1 => Overflow::Clip, 2 => Overflow::Hidden, 3 | 4 => Overflow::Scroll, _ => Overflow::Visible } }

fn run(nums: &[f32]) -> Result<String, String> {
    let mut r = R { v: nums, i: 0 };
    let nc = r.next().ok_or("empty")? as usize;
    if nc < 24 || r.i + nc > nums.len() { return Err("container".into()); }
    let c = &nums[r.i..r.i + nc];
    r.i += nc;
    let mut cr = R { v: &c[24..], i: 0 };
    let tc = template(&mut cr, false).ok_or("template")?;
    let tr = template(&mut cr, false).ok_or("template")?;
    let ac: Vec<TrackSizingFunction> = template(&mut cr, true).ok_or("template")?.into_iter().map(|t| match t { GridTemplateComponent::Single(s) => s, _ => unreachable!() }).collect();
    let ar: Vec<TrackSizingFunction> = template(&mut cr, true).ok_or("template")?.into_iter().map(|t| match t { GridTemplateComponent::Single(s) => s, _ => unreachable!() }).collect();
    let n = r.next().ok_or("items")? as usize;
    // TaffyTree lays a childless node out as a leaf, not as a grid
    if n == 0 { return Err("empty".into()); }
    let mut tree: TaffyTree<Leaf> = TaffyTree::new();
    tree.disable_rounding();
    let mut children = vec![];
    for _ in 0..n {
        if r.i + 51 > nums.len() { return Err("item".into()); }
        let d = &nums[r.i..r.i + 48];
        let m = &nums[r.i + 48..r.i + 51];
        r.i += 51;
        let fl = ival(d[46]);
        let max_w = fin(m[1]).max(0.0);
        let style = Style {
            grid_column: Line { start: placement(d[0], d[1]), end: placement(d[2], d[3]) },
            grid_row: Line { start: placement(d[4], d[5]), end: placement(d[6], d[7]) },
            size: Size { width: dim(d[8], d[9]), height: dim(d[10], d[11]) },
            min_size: Size { width: lpa_max(d[12], d[13]), height: lpa_max(d[14], d[15]) },
            max_size: Size { width: lpa_max(d[16], d[17]), height: lpa_max(d[18], d[19]) },
            margin: Rect { left: margin(d[20], d[21]), right: margin(d[22], d[23]), top: margin(d[24], d[25]), bottom: margin(d[26], d[27]) },
            padding: Rect { left: len_pct(d[28], d[29]), right: len_pct(d[30], d[31]), top: len_pct(d[32], d[33]), bottom: len_pct(d[34], d[35]) },
            border: Rect { left: LengthPercentage::length(fin(d[36]).clamp(0.0, 1e7)), right: LengthPercentage::length(fin(d[37]).clamp(0.0, 1e7)),
                top: LengthPercentage::length(fin(d[38]).clamp(0.0, 1e7)), bottom: LengthPercentage::length(fin(d[39]).clamp(0.0, 1e7)) },
            box_sizing: if d[40] == 1.0 { BoxSizing::ContentBox } else { BoxSizing::BorderBox },
            aspect_ratio: if d[41].is_finite() && d[41] > 0.0 { Some(d[41].min(1e6)) } else { None },
            overflow: Point { x: overflow(d[42]), y: overflow(d[43]) },
            scrollbar_width: 0.0,
            align_self: if d[44] < 0.0 || !d[44].is_finite() { None } else { Some(item_align(d[44])) },
            justify_self: if d[45] < 0.0 || !d[45].is_finite() { None } else { Some(item_align(d[45])) },
            item_is_replaced: fl & 1 != 0,
            item_is_compressible_replaced: fl & 2 != 0,
            ..Default::default()
        };
        let leaf = Leaf { min_w: fin(m[0]).clamp(0.0, max_w), max_w, line: fin(m[2]).max(0.0) };
        children.push(tree.new_leaf_with_context(style, leaf).map_err(|e| format!("{e:?}"))?);
    }
    let flow = match ival(c[0]) { 1 => GridAutoFlow::Column, 2 => GridAutoFlow::RowDense, 3 => GridAutoFlow::ColumnDense, _ => GridAutoFlow::Row };
    let known = Size { width: opt(c[9]), height: opt(c[10]) };
    let gap = |t: f32, v: f32| match tagv(t, v) { (2, v) => LengthPercentage::percent(v), (1, v) => LengthPercentage::length(v), _ => LengthPercentage::length(0.0) };
    let mx = |v: f32| opt(v).map(LengthPercentageAuto::length).unwrap_or(LengthPercentageAuto::auto());
    let root_style = Style {
        display: Display::Grid,
        grid_auto_flow: flow,
        gap: Size { width: gap(c[1], c[2]), height: gap(c[3], c[4]) },
        align_content: content_align(c[5]),
        justify_content: content_align(c[6]),
        align_items: item_align(c[7]),
        justify_items: item_align(c[8]),
        size: Size { width: known.width.map(Dimension::length).unwrap_or(Dimension::auto()), height: known.height.map(Dimension::length).unwrap_or(Dimension::auto()) },
        min_size: Size { width: mx(c[13]), height: mx(c[15]) },
        max_size: Size { width: mx(c[14]), height: mx(c[16]) },
        grid_template_columns: tc,
        grid_template_rows: tr,
        grid_auto_columns: ac,
        grid_auto_rows: ar,
        ..Default::default()
    };
    let root = tree.new_with_children(root_style, &children).map_err(|e| format!("{e:?}"))?;
    let space = Size { width: known.width.map(AvailableSpace::Definite).unwrap_or(avail(c[11])), height: known.height.map(AvailableSpace::Definite).unwrap_or(avail(c[12])) };
    tree.compute_layout_with_measure(root, space, |inputs, _node, ctx, style| {
        taffy::compute_leaf_layout(inputs, style, |_, _| 0.0, |k, a| match &ctx { Some(l) => content(l, k, a), None => Size::ZERO })
    }).map_err(|e| format!("{e:?}"))?;
    if std::env::var("NN_ORACLE_DEBUG").is_ok() {
        if let taffy::DetailedLayoutInfo::Grid(info) = tree.detailed_layout_info(root) {
            eprintln!("columns: {:?}", info.columns.positions);
            eprintln!("rows: {:?}", info.rows.positions);
        }
    }
    let l = tree.layout(root).map_err(|e| format!("{e:?}"))?;
    let mut s = format!("ok {} {}", l.size.width, l.size.height);
    for ch in children {
        let cl = tree.layout(ch).map_err(|e| format!("{e:?}"))?;
        s += &format!(" {} {} {} {}", cl.location.x, cl.location.y, cl.size.width, cl.size.height);
    }
    Ok(s)
}

fn main() {
    let stdin = io::stdin();
    let mut out = io::BufWriter::new(io::stdout());
    for line in stdin.lock().lines() {
        let line = line.unwrap();
        let nums: Vec<f32> = line.split_whitespace().map(|t| t.parse::<f32>().unwrap_or(f32::NAN)).collect();
        let res = std::panic::catch_unwind(|| run(&nums));
        match res {
            Ok(Ok(s)) => writeln!(out, "{s}").unwrap(),
            Ok(Err(e)) => writeln!(out, "skip {e}").unwrap(),
            Err(_) => writeln!(out, "panic").unwrap(),
        }
        out.flush().unwrap();
    }
}
