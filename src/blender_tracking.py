"""Feed measured pixel tracks to Blender's libmv reconstruction without opening user media."""
import math
import os

import bpy
from mathutils import Matrix


def solve(job, root):
    w, h = int(job["width"]), int(job["height"])
    tracks = job["tracks"]
    if not 16 <= min(w,h) <= max(w,h) <= 8192 or not 8 <= len(tracks) <= 5000:
        raise ValueError("Check plate size and tracks")
    end = max(int(k[0]) for t in tracks for k in t["keys"])
    if not 1 <= end < 5000:
        raise ValueError("Use 2 to 5000 frames")
    # Blender requires a clip to define the sensor gate and sequence length.
    path = root / "plate00001.png"
    img = bpy.data.images.new("Gate", width=w, height=h)
    img.filepath_raw = str(path)
    img.file_format = "PNG"
    img.save()
    for i in range(2, end+2):
        os.link(path, root / f"plate{i:05}.png")
    clip = bpy.data.movieclips.load(str(path))
    tracking = clip.tracking
    camera = tracking.camera
    camera.focal_length_pixels = float(job.get("focal") or w)
    settings = tracking.settings
    settings.use_tripod_solver = bool(job.get("tripod"))
    settings.use_keyframe_selection = True
    settings.refine_intrinsics_focal_length = bool(job.get("refine"))
    ids = {}
    for i, t in enumerate(tracks):
        keys = t["keys"]
        if len(keys) < 2:
            continue
        name = f"Point{i}"
        track = tracking.tracks.new(name=name, frame=int(keys[0][0])+1)
        ids[name] = t["id"]
        for f, x, y, *_ in keys:
            track.markers.insert_frame(int(f)+1, co=(x/w, 1-y/h))
    area = bpy.context.screen.areas[0]
    area.type = "CLIP_EDITOR"
    area.spaces.active.clip = clip
    region = next(r for r in area.regions if r.type == "WINDOW")
    with bpy.context.temp_override(area=area, region=region):
        bpy.ops.clip.solve_camera()
    reconstruction = tracking.objects[0].reconstruction
    if not reconstruction.is_valid:
        raise ValueError("Blender could not solve these tracks")
    frames = {}
    for cam in reconstruction.cameras:
        cv = Matrix.Diagonal((1,-1,-1,1)) @ cam.matrix.inverted()
        frames[cam.frame-1] = dict(R=[list(row) for row in cv.to_3x3()], t=list(cv.translation))
    points = [dict(id=ids[t.name], X=list(t.bundle), error=t.average_error)
              for t in tracking.tracks if t.has_bundle]
    focal = camera.focal_length_pixels
    return dict(frames=frames, points=points, rms=reconstruction.average_error,
                mode="tripod" if settings.use_tripod_solver else "free",
                focal_px=focal, center=[w/2,h/2], pixel_aspect=1,
                fov_h=math.degrees(2*math.atan(w/(2*focal))), fov_v=math.degrees(2*math.atan(h/(2*focal))),
                notes=["Blender libmv reconstruction"], per_frame={}, used_tracks=len(points), key_frames=len(frames))
