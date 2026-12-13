# NG-CHM
The NG-CHM Heat Map Viewer is a dynamic, graphical environment for exploration of clustered or
non-clustered heat map data in a web browser.
It supports zooming, panning, searching, covariate bars, and link-outs
that enable deep exploration of patterns and associations in heat maps.
This [demo video](https://youtu.be/DuObpGNpDhw) quickly demonstrates the viewer's major features.

The project [homepage](https://bioinformatics.mdanderson.org/main/NG-CHM-V2:Overview)
includes additional documentation, introductory videos, and tutorials. 

## Browser requirement

The viewer's command framework requires the browser's native `structuredClone()` API.

| Browser | First version with `structuredClone()` | Released |
| --- | --- | --- |
| Firefox | 94 | November 2021 |
| Chrome | 98 | February 2022 |
| Microsoft Edge | 98 | February 2022 |
| Safari (macOS and iOS) | 15.4 | March 2022 |

These are the first versions that provide this API, not minimum supported versions for
NG-CHM or a commitment to test or support those browser releases. See the
[Web Platform DX release dates](https://web-platform-dx.github.io/web-features-explorer/features/structured-clone/).

To build image:

```bash
docker build \
       --build-arg="GIT_COMMIT=$(git rev-parse --short HEAD)" \
       --build-arg="GIT_LATEST_TAG=$(git describe --tags --abbrev=0)" \
       -t ngchm:latest .
```
