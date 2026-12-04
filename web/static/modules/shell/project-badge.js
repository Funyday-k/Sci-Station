const svgNamespace = "http://www.w3.org/2000/svg";
export const defaultProjectColor = "#4F7CAC";
export const projectBadgeShapes = Object.freeze({
  rounded: ["圆角方形", "Rounded square", "M8 2h8a6 6 0 0 1 6 6v8a6 6 0 0 1-6 6H8a6 6 0 0 1-6-6V8a6 6 0 0 1 6-6z"],
  circle: ["圆形", "Circle", "M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20z"],
  hex: ["六边形", "Hexagon", "M12 2l9 5v10l-9 5-9-5V7z"],
  shield: ["盾牌", "Shield", "M12 2L4 5.5v6.2c0 5.1 3.4 9.6 8 10.8 4.6-1.2 8-5.7 8-10.8V5.5L12 2z"],
  cat: ["猫耳", "Cat", "M4 9l2-5.5 4.2 3.2h3.6L18 3.5 20 9v6.5A6.5 6.5 0 0 1 13.5 22h-3A6.5 6.5 0 0 1 4 15.5V9z"],
  cloud: ["云朵", "Cloud", "M7.5 19h9.5a4.2 4.2 0 0 0 .5-8.35A5.5 5.5 0 0 0 6.8 9.4 4.3 4.3 0 0 0 7.5 19z"]
});

export function projectBadgeColor(value) {
  return /^#[0-9a-f]{6}$/i.test(value || "") ? value.toUpperCase() : defaultProjectColor;
}

export function projectBadgeLabel(value) {
  return Array.from((value || "").trim())[0] || "";
}

export function projectBadgeNode(project = {}) {
  const color = projectBadgeColor(project.colorHex);
  const badge = document.createElement("span");
  badge.className = "project-badge";
  badge.setAttribute("aria-hidden", "true");
  badge.style.setProperty("--project-color", color);
  const shape = Object.hasOwn(projectBadgeShapes, project.badgeShape) ? project.badgeShape : "";
  if (!shape) {
    const symbol = /^[a-z0-9][a-z0-9.-]{0,79}$/i.test(project.iconName || "") ? project.iconName : "folder";
    const img = document.createElement("img");
    img.alt = "";
    img.src = "/api/workspace/symbol/" + encodeURIComponent(symbol);
    badge.append(img);
    return badge;
  }

  badge.dataset.shape = shape;
  const svg = document.createElementNS(svgNamespace, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  const path = document.createElementNS(svgNamespace, "path");
  path.setAttribute("d", projectBadgeShapes[shape][2]);
  path.setAttribute("fill", color);
  svg.append(path);
  badge.append(svg);

  const label = projectBadgeLabel(project.badgeLabel);
  if (label) {
    const glyph = document.createElement("span");
    glyph.textContent = label;
    const luminance = [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
      const channel = parseInt(color.slice(1 + 2 * index, 3 + 2 * index), 16) / 255;
      return sum + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    }, 0);
    glyph.style.color = luminance > Math.sqrt(0.0525) - 0.05 ? "black" : "white";
    badge.append(glyph);
  }
  return badge;
}
