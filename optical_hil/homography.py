"""Pure-Python 8-DOF projective homography, 4x4 key ROI masks, and orientation detection.

Zero third-party dependencies (no numpy or OpenCV required).
Maps canonical board coordinates ``[0, 1] x [0, 1]`` (TL=(0,0), TR=(1,0),
BR=(1,1), BL=(0,1)) to camera pixel coordinates and generates interior per-key
sampling ROIs inset from cell edges to reject neighbor LED bleed.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Sequence

from . import CORNER_ORDER_CW_0DEG, ui_index_to_hw_index

Point2D = tuple[float, float]
BBox = tuple[int, int, int, int]  # (x0, y0, x1, y1), x1/y1 exclusive


def solve_linear_system(matrix: Sequence[Sequence[float]], rhs: Sequence[float]) -> list[float]:
    """Solve A*x = b via Gaussian elimination with partial pivoting."""
    n = len(rhs)
    if n == 0 or len(matrix) != n:
        raise ValueError("Matrix dimensions must match rhs length")

    aug = [list(map(float, matrix[i])) + [float(rhs[i])] for i in range(n)]
    for col in range(n):
        pivot_row = max(range(col, n), key=lambda r: abs(aug[r][col]))
        pivot_val = aug[pivot_row][col]
        if abs(pivot_val) < 1e-12:
            raise ValueError("Singular or ill-conditioned linear system in homography solve")
        if pivot_row != col:
            aug[col], aug[pivot_row] = aug[pivot_row], aug[col]

        inv_pivot = 1.0 / aug[col][col]
        for j in range(col, n + 1):
            aug[col][j] *= inv_pivot

        for r in range(n):
            if r == col:
                continue
            factor = aug[r][col]
            if factor != 0.0:
                for j in range(col, n + 1):
                    aug[r][j] -= factor * aug[col][j]

    return [aug[i][n] for i in range(n)]


@dataclass(frozen=True)
class Homography:
    """3x3 projective homography normalized so h[2][2] == 1.0."""

    matrix: tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float]]

    @classmethod
    def from_point_correspondences(
        cls,
        src_pts: Sequence[Point2D],
        dst_pts: Sequence[Point2D],
    ) -> Homography:
        """Compute exact 8-DOF homography mapping 4 src points to 4 dst points."""
        if len(src_pts) != 4 or len(dst_pts) != 4:
            raise ValueError("Exactly 4 point correspondences are required")

        # Validate non-collinearity of both quads via triangle areas
        for label, pts in (("source", src_pts), ("destination", dst_pts)):
            for i in range(4):
                p0 = pts[i]
                p1 = pts[(i + 1) % 4]
                p2 = pts[(i + 2) % 4]
                area2 = abs((p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]))
                if area2 < 1e-6:
                    raise ValueError(f"Degenerate or collinear {label} quad points")

        a_rows: list[list[float]] = []
        b_vals: list[float] = []
        for (u, v), (x, y) in zip(src_pts, dst_pts):
            a_rows.append([u, v, 1.0, 0.0, 0.0, 0.0, -x * u, -x * v])
            b_vals.append(x)
            a_rows.append([0.0, 0.0, 0.0, u, v, 1.0, -y * u, -y * v])
            b_vals.append(y)

        h = solve_linear_system(a_rows, b_vals)
        return cls(
            matrix=(
                (h[0], h[1], h[2]),
                (h[3], h[4], h[5]),
                (h[6], h[7], 1.0),
            )
        )

    @classmethod
    def from_unit_square_to_quad(cls, corners_tl_tr_br_bl: Sequence[Point2D]) -> Homography:
        """Map canonical unit square [0,1]x[0,1] -> camera quad (TL, TR, BR, BL)."""
        unit_quad = ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0))
        return cls.from_point_correspondences(unit_quad, corners_tl_tr_br_bl)

    @classmethod
    def from_corner_key_centers(cls, corner_centers_tl_tr_br_bl: Sequence[Point2D]) -> Homography:
        """Map the 4 corner key centers in unit square -> camera pixel coordinates.

        In the 4x4 grid, corner cell centers lie at (0.125, 0.125), (0.875, 0.125),
        (0.875, 0.875), and (0.125, 0.875). Solving directly from those canonical
        coordinates extrapolates the full [0,1]x[0,1] board quad projectively!
        """
        center_quad = ((0.125, 0.125), (0.875, 0.125), (0.875, 0.875), (0.125, 0.875))
        return cls.from_point_correspondences(center_quad, corner_centers_tl_tr_br_bl)

    def project(self, u: float, v: float) -> Point2D:
        """Project canonical (u, v) to destination (x, y)."""
        m = self.matrix
        w = m[2][0] * u + m[2][1] * v + m[2][2]
        if abs(w) < 1e-12:
            raise ValueError("Homography projection hit point at infinity")
        x = (m[0][0] * u + m[0][1] * v + m[0][2]) / w
        y = (m[1][0] * u + m[1][1] * v + m[1][2]) / w
        return (x, y)

    def invert(self) -> Homography:
        """Compute exact analytical 3x3 inverse normalized to h[2][2] == 1.0."""
        ((a, b, c), (d, e, f), (g, h, i)) = self.matrix
        c00 = e * i - f * h
        c01 = -(d * i - f * g)
        c02 = d * h - e * g
        c10 = -(b * i - c * h)
        c11 = a * i - c * g
        c12 = -(a * h - b * g)
        c20 = b * f - c * e
        c21 = -(a * f - c * d)
        c22 = a * e - b * d
        det = a * c00 + b * c01 + c * c02
        if abs(det) < 1e-12:
            raise ValueError("Homography matrix is singular")
        # Adjugate transpose divided by det, then normalize by bottom-right entry
        inv = [
            [c00 / det, c10 / det, c20 / det],
            [c01 / det, c11 / det, c21 / det],
            [c02 / det, c12 / det, c22 / det],
        ]
        norm = inv[2][2]
        if abs(norm) < 1e-12:
            norm = 1.0
        return Homography(
            matrix=(
                (inv[0][0] / norm, inv[0][1] / norm, inv[0][2] / norm),
                (inv[1][0] / norm, inv[1][1] / norm, inv[1][2] / norm),
                (inv[2][0] / norm, inv[2][1] / norm, inv[2][2] / norm),
            )
        )

    def to_list(self) -> list[list[float]]:
        return [list(row) for row in self.matrix]

    @classmethod
    def from_list(cls, rows: Sequence[Sequence[float]]) -> Homography:
        if len(rows) != 3 or any(len(r) != 3 for r in rows):
            raise ValueError("Homography matrix must be 3x3")
        return cls(
            matrix=(
                (float(rows[0][0]), float(rows[0][1]), float(rows[0][2])),
                (float(rows[1][0]), float(rows[1][1]), float(rows[1][2])),
                (float(rows[2][0]), float(rows[2][1]), float(rows[2][2])),
            )
        )


@dataclass(frozen=True)
class KeyROI:
    """Interior optical sampling region for a single Keybow 2040 key."""

    ui_index: int
    hw_index: int
    row: int
    col: int
    polygon_px: tuple[Point2D, Point2D, Point2D, Point2D]
    bbox_px: BBox
    center_px: Point2D

    def shifted(self, dx: int, dy: int) -> KeyROI:
        """Return a copy shifted by (-dx, -dy), e.g. into ROI-cropped image coordinates."""
        poly = tuple((p[0] - dx, p[1] - dy) for p in self.polygon_px)
        x0, y0, x1, y1 = self.bbox_px
        return KeyROI(
            ui_index=self.ui_index,
            hw_index=self.hw_index,
            row=self.row,
            col=self.col,
            polygon_px=poly,  # type: ignore[arg-type]
            bbox_px=(max(0, x0 - dx), max(0, y0 - dy), max(1, x1 - dx), max(1, y1 - dy)),
            center_px=(self.center_px[0] - dx, self.center_px[1] - dy),
        )

    def to_dict(self) -> dict[str, object]:
        return {
            "uiIndex": self.ui_index,
            "hwIndex": self.hw_index,
            "row": self.row,
            "col": self.col,
            "polygonPx": [[round(x, 2), round(y, 2)] for x, y in self.polygon_px],
            "bboxPx": list(self.bbox_px),
            "centerPx": [round(self.center_px[0], 2), round(self.center_px[1], 2)],
        }

    @classmethod
    def from_dict(cls, data: dict[str, object]) -> KeyROI:
        poly_raw = data["polygonPx"]
        poly = tuple((float(p[0]), float(p[1])) for p in poly_raw)  # type: ignore[index]
        bbox_raw = data["bboxPx"]
        center_raw = data["centerPx"]
        return cls(
            ui_index=int(data["uiIndex"]),  # type: ignore[arg-type]
            hw_index=int(data["hwIndex"]),  # type: ignore[arg-type]
            row=int(data["row"]),  # type: ignore[arg-type]
            col=int(data["col"]),  # type: ignore[arg-type]
            polygon_px=poly,  # type: ignore[arg-type]
            bbox_px=(int(bbox_raw[0]), int(bbox_raw[1]), int(bbox_raw[2]), int(bbox_raw[3])),  # type: ignore[index]
            center_px=(float(center_raw[0]), float(center_raw[1])),  # type: ignore[index]
        )


@dataclass(frozen=True)
class BoardROILayout:
    """Complete projective geometry and 16-key interior ROI layout for a Keybow 2040."""

    homography: Homography
    corners_px: tuple[Point2D, Point2D, Point2D, Point2D]
    board_crop_bbox: BBox
    rotation_deg: int
    inset_ratio: float
    key_rois: tuple[KeyROI, ...]

    def key_roi_by_hw(self, hw_index: int) -> KeyROI:
        for roi in self.key_rois:
            if roi.hw_index == hw_index:
                return roi
        raise KeyError(f"Missing ROI for hw_index={hw_index}")

    def key_roi_by_ui(self, ui_index: int) -> KeyROI:
        return self.key_rois[ui_index]


def build_board_roi_layout(
    corners_tl_tr_br_bl: Sequence[Point2D],
    frame_width: int,
    frame_height: int,
    rotation_deg: int = 0,
    inset_ratio: float = 0.22,
    crop_margin_ratio: float = 0.04,
) -> BoardROILayout:
    """Build homography, 16 interior per-key ROIs, and tight board privacy crop bbox.

    ``inset_ratio`` defaults to 0.22 (22% inset from each cell edge) to reject
    neighbor keycap light bleed. ``board_crop_bbox`` strictly encloses only the
    Keybow rectangle (with small ``crop_margin_ratio`` padding) so room/face
    background pixels are discarded on-device.
    """
    if not (0.05 <= inset_ratio <= 0.42):
        raise ValueError(f"inset_ratio must be in [0.05, 0.42], got {inset_ratio}")

    corners = tuple((float(p[0]), float(p[1])) for p in corners_tl_tr_br_bl)
    homography = Homography.from_unit_square_to_quad(corners)

    xs = [p[0] for p in corners]
    ys = [p[1] for p in corners]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    pad_x = max(2.0, (max_x - min_x) * crop_margin_ratio)
    pad_y = max(2.0, (max_y - min_y) * crop_margin_ratio)

    crop_x0 = max(0, int(math.floor(min_x - pad_x)))
    crop_y0 = max(0, int(math.floor(min_y - pad_y)))
    crop_x1 = min(frame_width, int(math.ceil(max_x + pad_x)))
    crop_y1 = min(frame_height, int(math.ceil(max_y + pad_y)))
    if crop_x1 <= crop_x0 or crop_y1 <= crop_y0:
        raise ValueError("Board ROI crop lies outside camera frame bounds")

    key_rois: list[KeyROI] = []
    cell = 0.25
    inset = cell * inset_ratio

    for ui_idx in range(16):
        row = ui_idx // 4
        col = ui_idx % 4
        hw_idx = ui_index_to_hw_index(ui_idx, rotation_deg)

        u0 = col * cell + inset
        u1 = (col + 1) * cell - inset
        v0 = row * cell + inset
        v1 = (row + 1) * cell - inset

        p_tl = homography.project(u0, v0)
        p_tr = homography.project(u1, v0)
        p_br = homography.project(u1, v1)
        p_bl = homography.project(u0, v1)
        center = homography.project((col + 0.5) * cell, (row + 0.5) * cell)

        px_xs = [p_tl[0], p_tr[0], p_br[0], p_bl[0]]
        px_ys = [p_tl[1], p_tr[1], p_br[1], p_bl[1]]
        bx0 = max(crop_x0, int(math.floor(min(px_xs))))
        by0 = max(crop_y0, int(math.floor(min(px_ys))))
        bx1 = min(crop_x1, max(bx0 + 1, int(math.ceil(max(px_xs)))))
        by1 = min(crop_y1, max(by0 + 1, int(math.ceil(max(px_ys)))))

        key_rois.append(
            KeyROI(
                ui_index=ui_idx,
                hw_index=hw_idx,
                row=row,
                col=col,
                polygon_px=(p_tl, p_tr, p_br, p_bl),
                bbox_px=(bx0, by0, bx1, by1),
                center_px=center,
            )
        )

    return BoardROILayout(
        homography=homography,
        corners_px=corners,  # type: ignore[arg-type]
        board_crop_bbox=(crop_x0, crop_y0, crop_x1, crop_y1),
        rotation_deg=rotation_deg % 360,
        inset_ratio=inset_ratio,
        key_rois=tuple(key_rois),
    )


def order_quad_corners(points: Sequence[Point2D]) -> tuple[Point2D, Point2D, Point2D, Point2D]:
    """Order 4 image-space points into (TL, TR, BR, BL) using centroid polar angle."""
    if len(points) != 4:
        raise ValueError("Expected 4 points")
    cx = sum(p[0] for p in points) / 4.0
    cy = sum(p[1] for p in points) / 4.0
    # In image coords (+x right, +y down), atan2(y-cy, x-cx) goes clockwise starting from right:
    # TL ~ -135 deg, TR ~ -45 deg, BR ~ +45 deg, BL ~ +135 deg.
    sorted_pts = sorted(points, key=lambda p: math.atan2(p[1] - cy, p[0] - cx))
    # Rotate list so top-left (smallest x + y) comes first while keeping CW order
    tl_idx = min(range(4), key=lambda i: sorted_pts[i][0] + sorted_pts[i][1])
    ordered = [sorted_pts[(tl_idx + k) % 4] for k in range(4)]
    return (ordered[0], ordered[1], ordered[2], ordered[3])


def detect_orientation_from_beacons(
    beacon_centroids_px: dict[int, Point2D],
) -> dict[str, object]:
    """Recover board rotation (0/90/180/270 deg) and board corners from 4 corner LED beacons.

    ``beacon_centroids_px`` maps hardware key indices ``{3, 15, 0, 12}`` to their
    observed ``(x, y)`` centroid in camera image coordinates.
    """
    required = {3, 15, 0, 12}
    if not required.issubset(beacon_centroids_px.keys()):
        missing = sorted(required - set(beacon_centroids_px.keys()))
        raise ValueError(f"Missing corner beacon centroids for HW keys: {missing}")

    pts_with_hw = [(hw, beacon_centroids_px[hw]) for hw in required]
    cx = sum(p[1][0] for p in pts_with_hw) / 4.0
    cy = sum(p[1][1] for p in pts_with_hw) / 4.0

    # Sort clockwise around centroid in image coordinates (+x right, +y down)
    cw_items = sorted(pts_with_hw, key=lambda item: math.atan2(item[1][1] - cy, item[1][0] - cx))
    tl_idx = min(range(4), key=lambda i: cw_items[i][1][0] + cw_items[i][1][1])
    cw_ordered = [cw_items[(tl_idx + k) % 4] for k in range(4)]

    hw_seq = tuple(item[0] for item in cw_ordered)
    center_pts_tl_tr_br_bl = tuple(item[1] for item in cw_ordered)

    # Expected clockwise sequences (TL, TR, BR, BL) for each non-mirrored rotation:
    expected_cw_by_rot = {
        0: (3, 15, 12, 0),
        90: (0, 3, 15, 12),
        180: (12, 0, 3, 15),
        270: (15, 12, 0, 3),
    }
    # Expected clockwise sequences if camera feed is horizontally mirrored (e.g. selfie webcam):
    expected_mirrored_by_rot = {
        0: (15, 3, 0, 12),
        90: (3, 0, 12, 15),
        180: (0, 12, 15, 3),
        270: (12, 15, 3, 0),
    }

    rotation_deg: int | None = None
    mirrored = False
    for rot, seq in expected_cw_by_rot.items():
        if hw_seq == seq:
            rotation_deg = rot
            mirrored = False
            break

    if rotation_deg is None:
        for rot, seq in expected_mirrored_by_rot.items():
            if hw_seq == seq:
                rotation_deg = rot
                mirrored = True
                break

    if rotation_deg is None:
        raise ValueError(
            f"Corner beacon geometry {hw_seq} does not match any valid rigid Keybow 2040 orientation "
            f"(expected cyclic rotation of {CORNER_ORDER_CW_0DEG})"
        )

    # Extrapolate full board outer corners [0,1]x[0,1] from the 4 corner key centers
    h_centers = Homography.from_corner_key_centers(center_pts_tl_tr_br_bl)
    board_corners_px = (
        h_centers.project(0.0, 0.0),
        h_centers.project(1.0, 0.0),
        h_centers.project(1.0, 1.0),
        h_centers.project(0.0, 1.0),
    )

    return {
        "rotationDeg": rotation_deg,
        "mirrored": mirrored,
        "clockwiseCornerHwKeys": list(hw_seq),
        "cornerKeyCentersPx": [[round(p[0], 2), round(p[1], 2)] for p in center_pts_tl_tr_br_bl],
        "boardCornersPx": [[round(p[0], 2), round(p[1], 2)] for p in board_corners_px],
    }
