"""Shared geometric invariants for the timeline consumers."""


def assert_timeline_geometry(timeline):
    rects = timeline.evaluate("""element => {
        const rect = node => {
            const r = node.getBoundingClientRect();
            return {top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height};
        };
        return {
            sections: [...element.querySelectorAll(':scope > .timeline-head, :scope > .graph, :scope > .marker-rows, :scope > .axis, :scope > .seek, :scope > .later-notes')]
                .filter(node => node.getBoundingClientRect().height > 0).map(rect),
            graph: rect(element.querySelector('.graph')),
            plot: rect(element.querySelector('.plot')),
            peaks: element.querySelector('.peak-labels') ? rect(element.querySelector('.peak-labels')) : null,
            timeline: rect(element),
            player: element.parentElement.querySelector(':scope > .player') ? rect(element.parentElement.querySelector(':scope > .player')) : null,
            rails: [...element.querySelectorAll('.marker-rail')].map(rail => [...rail.querySelectorAll('.marker')].map(rect))
        };
    }""")
    assert rects["plot"]["height"] >= 30, rects
    assert rects["plot"]["bottom"] <= rects["graph"]["bottom"] + 0.5, rects
    if rects["peaks"]:
        assert rects["peaks"]["bottom"] <= rects["plot"]["top"] + 0.5, rects
    sections = rects["sections"]
    assert all(a["bottom"] <= b["top"] + 0.5 for a, b in zip(sections, sections[1:])), rects
    assert sections[-1]["bottom"] <= rects["timeline"]["bottom"] + 0.5, rects
    if rects["player"]:
        assert rects["timeline"]["bottom"] <= rects["player"]["top"] + 0.5, rects
    for rail in rects["rails"]:
        assert all(a["right"] <= b["left"] + 0.5 for a, b in zip(rail, rail[1:])), rects
