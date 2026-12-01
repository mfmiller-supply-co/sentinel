(function () {
    try {
        var root = document.documentElement;
        var cachedVars = localStorage.getItem("sentinel.theme.vars.v1");
        var cachedMeta = localStorage.getItem("sentinel.theme.meta.v1");
        var parsedVars = null;
        if (cachedVars) {
            parsedVars = JSON.parse(cachedVars);
            for (var k in parsedVars) {
                if (Object.prototype.hasOwnProperty.call(parsedVars, k)) {
                    root.style.setProperty(k, parsedVars[k]);
                }
            }
        }
        var canvasColor = (parsedVars && parsedVars["--bg-canvas"]) || "#282828";
        if (cachedMeta) {
            var meta = JSON.parse(cachedMeta);
            if (meta.mode) {
                root.dataset.theme = meta.mode;
                root.style.colorScheme = meta.mode;
            }
            if (meta.themeId) root.dataset.themeId = meta.themeId;
            if (meta.density) root.dataset.density = meta.density;
            root.dataset.bgPattern = meta.bgPattern || "dot-matrix";
            if (!parsedVars && meta.bgCanvas) canvasColor = meta.bgCanvas;
        }
        root.style.backgroundColor = canvasColor;
        var tc = document.getElementById("sentinel-theme-color");
        if (tc) tc.setAttribute("content", canvasColor);
    } catch (_) {}
})();
