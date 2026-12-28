# Virtual Camera

Use a phone or Quest as a camera in Image Viewer’s 3D space. Each take is an independent camera with editable position, XYZ rotation and vertical field-of-view curves. Save the scene normally as USD.

![Virtual Camera in the 3D workspace](../images/virtual-camera.png)

## Camera rigs

Open **Window → Virtual Camera → Camera rig**. Choose a preset and click **Create rig**. This creates ordinary USD transform groups and a perspective camera, selects it under **Start from**, and looks through it. You can scrub, animate and render the rig without pairing a device.

For a car shot, try the following.

1. Animate a vehicle. Select **Russian arm** and choose the car under **Mount on**. Use **Offset XYZ** for the mounting point in the car’s local coordinates. Set arm length, swing and elevation. Optionally select another vehicle under **Subject** and enable **Aim at subject**.
2. Create the rig. In the Outliner key the Swing group’s Y rotation, Elevation’s X rotation and Extension’s negative Z position. For instance, animate Z from −4 to −2 to retract the arm. Use the Head group for additional tilt, pan and roll.
3. Pair a phone or Quest. Disable **Track translation** to operate just the head, or leave it on to move inside the rig. **Horizon lock** compensates for roll while tracking. Set the first frame and record a take.
4. Select the saved take, then scrub. The take stores the local operator motion under the same head. Adjusting the arm affects all its takes. For an independent copy select the take under **Start from** and click **Bake start camera**. This samples the full scene timeline into a new world-space camera and leaves the rig intact.

| Preset | Starting behaviour |
|---|---|
| Free camera | Returns to the current view without creating groups |
| Camera cage | Rigid mount on a vehicle or any animated transform |
| Follower car | Samples a subject’s position and orientation with a time delay and local offset |
| Russian arm / Technocrane | Separate swing, elevation and telescoping extension groups |
| Dolly / Cable cam | Straight travel between offset and offset plus travel over the shot |
| Drone | Elevated travel with a downward tilt |
| Steadicam | Horizon lock and 180 ms tracking smoothing |
| Turntable | One orbit about the mount’s origin |

Distances use scene units and angles use degrees. **Travel XYZ** is relative to the mount. Edit the Platform position curves for a curved path or changes in speed. To combine a follower and crane, set a positive arm length on the follower. Use unscaled mounts for predictable physical distances.

**Mount on** follows its parent live. Follower delay and subject aim generate editable keys when you create the rig. Recreate those keys by creating a new rig after changing the subject path or the arm geometry. Sampled subject motion uses scene transforms before viewport-only effects such as terrain corrections. Baking samples the rendered camera pose and can take time on complex scenes. Sampled rigs and baking support up to 18,000 frames.

## Quest USB on macOS

This option uses Quest Browser on localhost through a USB cable. It needs no Wi-Fi or HTTPS certificate. The browser treats localhost as a secure context for WebXR.

The Image Viewer installer checks for an existing Android Debug Bridge (ADB) on PATH, in Android SDK locations and in Homebrew. If missing, it downloads Google Platform Tools 36.0.2, checks the archive SHA-256 and installs only ADB, support libraries and notices under `~/.imageviewer/platform-tools`. Supported downloads cover Apple Silicon and Intel Macs, Windows and x86-64 Linux. The private copy does not change PATH. If the host is offline, Wi-Fi pairing remains available. Run `python install.py` from the viewer folder to retry or click **Quest USB** when back online.

1. Enable Developer Mode for your headset in the Meta Horizon app. Meta may require developer account verification.
2. Connect the Quest with a USB data cable. Put on the headset and allow USB debugging for your own Mac when prompted, which can happen on the first **Quest USB** click. If prompted during pairing, click **Quest USB** again after approval. Leave only the Quest connected as an Android device. For diagnostics with the private Mac copy, run `~/.imageviewer/platform-tools/36.0.2-darwin/adb devices`.
3. In a 3D scene, choose **Window → Virtual Camera**. Leave **Share mesh preview** enabled and click **Quest USB**. The viewer forwards only the controller service and asks the headset to open it. If needed, open **http://localhost:9443** manually in Quest Browser.
4. Enter the six digits on the Mac, press **Connect**, then wait for **Scene ready** and select **Enter VR**. Keep the cable connected and clear of your feet. Click **Disconnect** when finished.

On subsequent sessions start at step 3. For the following commands substitute the full path above if using the private copy. If port 9443 is occupied, check `adb -d reverse --list`. Image Viewer will not overwrite an existing mapping. If an interrupted session left its own mapping behind, remove it with `adb -d reverse --remove tcp:9443`.

## Wi-Fi pairing

1. Update the extension and install its requirements in ComfyUI’s Python environment. Restart ComfyUI. The pairing listener uses `cryptography>=41` for session certificates and OpenCV for QR codes.
2. Connect both devices to the same trusted Wi-Fi. On the computer, open ComfyUI on its own loopback address, for example [localhost on port 8188](http://127.0.0.1:8188/). Leave ComfyUI bound to loopback.
3. Open a 3D scene, choose one perspective view, then **Window → Virtual Camera**. Start from the current view or a perspective camera without a look-at target. Set the playhead to the first frame of the take.
4. For Quest, **Share mesh preview** is on by default. The paired device can request a simplified geometry copy. Turn it off before pairing for monitor-only use. Leave **Allow object moves** off unless you want to move items.
5. Click **Pair device**. If prompted, select the computer’s Wi-Fi IP. Allow the local network connection in the host firewall. Bookmark the displayed address on Quest and enter the six-digit code, or scan the QR or use **Copy pairing link**. Pair within three minutes. Five incorrect attempts disable code entry for that session. Disconnect and pair again to get a new code. Keep the link and code private. One device can connect per session.
6. Hold your device where you want the shot to start and press **Recenter**. Try **Save pose** for one camera, or **Record take** and **Stop & save** for animation. Stay on this 3D tab until the take is saved. Disconnect before switching projects or rendering.

**iPhone with the ARKit app** works with the automatically generated certificate. **Browser motion and Quest WebXR** need an HTTPS origin trusted by the device. See the browser setup below before using those modes.

## iPhone with position and rotation

Open [VirtualCamera.xcodeproj](../../vcam/ios/VirtualCamera.xcodeproj) on a Mac with Xcode. Select the VirtualCamera target, choose your development team under Signing & Capabilities, and give it a unique bundle identifier. Choose a connected ARKit-capable iPhone running iOS 16 or later, enable Developer Mode if prompted, then build and run. The project is source code and needs your signing identity.

In the app, scan the QR code or paste the entire pairing link. Allow camera and local network access. The app checks the server certificate against the fingerprint in the link. Walk slowly in a well-lit area with visible details. The phone transmits poses and controls. Its physical camera image stays on the phone. The preview is the computer’s 3D viewport. Rotating the interface recenters tracking. Moving the app into the background disconnects it.

## Browser setup

The temporary HTTPS service listens on the selected private IPv4 address. It only serves the controller, bundled Three.js and the pairing socket. The automatically generated certificate changes with each session. If a browser reports a certificate warning, set up a trusted certificate before using browser tracking.

Provide a PEM certificate chain and its private key through the environment that starts ComfyUI. For example, on macOS, with a certificate already trusted by the target device and issued for the Wi-Fi address or a local hostname:

```sh
export IMAGEVIEWER_VCAM_CERT="$HOME/.imageviewer/camera.crt"
export IMAGEVIEWER_VCAM_KEY="$HOME/.imageviewer/camera.key"
export IMAGEVIEWER_VCAM_PORT=9443
```

By default the service tries port 9443 and falls back to a temporary port if busy. A bookmark works while the address and port stay the same. Setting a port explicitly disables fallback. If using a DNS name, also set `IMAGEVIEWER_VCAM_HOST` to that hostname without a port. It must resolve to the selected address on the phone or headset. Otherwise the certificate must cover the selected IP address. Restart ComfyUI from that environment. Keep the key on the host. A guest Wi-Fi network or VPN may prevent local device connections. Restrict any firewall rule to your private network. Do not forward the port to the internet.

### Phone browser

Open the pairing link on the phone and turn it sideways. If the rotation prompt stays visible, turn off Portrait Orientation Lock in Control Center. The 16:9 viewfinder fills the available landscape space. Tap **Fit** to see the whole source image when its edges are cropped, or **Fill** to return. This only changes the phone preview. Tap **Lens** to show or hide focal length, focus and aperture.

Drag the **Move** and **Look** sticks together to travel and turn. Release either stick to center it. Use the arrows for height. For sensor control, tap **Motion** and grant orientation access. **Hold** freezes sensor orientation. Browser mode uses touch for translation even when motion tracking is on. The viewfinder is a compressed 480-pixel-wide preview at up to ten frames per second.

**Recenter** returns the camera to its position and direction at pairing. Hold the phone where you want neutral to be and tap the button. **Centered** confirms that the viewer applied the reset. On a moving rig this returns to the starting pose relative to the mount. During recording the reset becomes part of the take. Enabling Motion or changing screen orientation recalibrates without returning to the starting pose.

### Hide browser tabs on iPhone

Tap **⛶** for full screen. If Safari restricts page fullscreen, use its Home Screen web app mode.

1. With the controller open in Safari, tap **Share → Add to Home Screen**. Enable **Open as Web App** if offered and tap **Add**.
2. Finish any recording. In Image Viewer click **Disconnect**, then **Pair device**.
3. Open **Virtual Camera** from the Home Screen and enter the new six-digit code. Pair on the Mac before opening the icon each time.

The icon opens the controller address without the previous pairing token. Keep the same host and port. If the address changes, add the current page again. Web app mode still needs a trusted HTTPS connection for Motion.

![Landscape browser viewfinder with Move and Look sticks](../images/virtual-camera-phone.png)

### Quest 3

Open the pairing link in Quest Browser, or type the displayed HTTPS address and enter the short code shown underneath it. Choose **Head**, **Left grip** or **Right grip** as the tracking source, then wait for **Scene ready** and select **Enter VR**. Allow immersive VR. Keep the selected controller awake and visible to the headset. Use a clear physical play area with the headset boundary enabled.

| Control | Action |
| --- | --- |
| Left trigger | Recenter |
| Right trigger | Start or stop recording |
| Left grip button | Save a camera pose |
| Left thumbstick | Move through the scene |
| Right thumbstick | Flick left or right to select focal length, focus distance or f-stop below the monitor. Push up to increase or down to decrease. Hold to adjust faster. |
| Right grip button | When enabled, point and hold to translate a static object. Release to commit. |
| Both hands or controllers | Hold them apart to frame the monitor. Change the spacing to resize it and tilt the pair to roll it. |
| One tracked hand or controller | The monitor sits above the grip. Lower it to move the picture out of view. |

The monitor shows the active camera’s picture at its set aspect ratio and field of view, excluding the surrounding overscan and other panes. The free perspective view uses the active pane. The tracking source still controls the camera. Moving the monitor alone does not zoom the lens.

Without mesh sharing the monitor shows the viewer feed in an empty VR space. With sharing enabled you get a flat-colour stereo copy of supported visible meshes at pairing time, up to 65,000 triangles. Large meshes, instances, textures and effects can be missing. Re-pair to refresh the copy. Moving objects is limited to eligible unlocked, unparented primitives, meshes and models without animated position. It is disabled while recording. Undo the move in Image Viewer.

## Camera controls and takes

- **Units per metre** scales physical movement from 0.1 to 100 scene units per metre. Smoothing is in milliseconds. Use zero for direct tracking. The six axis locks constrain position and rotation independently.
- **Focal length** controls the lens. Focus distance and f-stop are static settings on the resulting camera, used by USD and Blender. Set f-stop to zero to disable depth of field. The streamed raster preview does not simulate focus blur.
- Set the timeline to **Loop** before recording to capture repeated takes. Recording uses the selected playback range or the full timeline. The first pass starts at the playhead if it is in range. Each wrap saves the completed take and starts another at the first frame of the range. **Stop & save** keeps the last partial pass. The shot length stays unchanged.
- Other playback modes record one continuous take and extend the shot when saved if needed. Recording uses the scene frame rate. Each take supports up to 18,000 frames. A tracking gap over 1.5 seconds ends the recording.
- Select a saved take to disconnect and look through its camera. Scrub or edit it in the Curve Editor. Save the USD scene to retain the cameras. The Blender export’s separate animation limits still apply.
