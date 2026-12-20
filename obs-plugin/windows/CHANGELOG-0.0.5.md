# IIDX.DOG OBS Tracker 0.0.5 (Windows x64 Preview)

- Added **Debug Mode**, on by default, to retain evidence of partially or unsuccessfully recognized result frames for local review.
- **Session Retain** keeps five complete plugin runs by default, including runs without screenshots. Enter zero or a negative value to disable cleanup.
- **Add Difficulty Overlay** adds a confirmed DBR/DBM chart tier beside the title of the saved screenshot, without changing the live overlay. Original pixels are recoverable.
- **Screenshot on Successful Recognition** is optional and off by default. A screenshot is based on local recognition, not HTTP upload success. Earlier failure evidence is not replaced.
- Screenshots remain on the computer and do not change or retry score submission.
- adjusted pixelated detection region

Target: OBS Studio 33.0.3 Windows x64. Unsigned; native Windows OBS runtime has not been verified. Test in a separate OBS profile with the token blank.
