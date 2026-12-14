/* 图标辅助：生成内联 SVG use，避免各处重复拼接字符串 */
(function (global) {
  'use strict';
  global.icon = function (name, size = 16, cls = '') {
    return `<svg class="${cls}" width="${size}" height="${size}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  };
})(window);
