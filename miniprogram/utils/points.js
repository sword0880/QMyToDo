function getPointSummary(options) {
  const settings = options || {};
  const pointMode = settings.pointMode || 'cumulative';
  const defaultThreshold = pointMode === 'daily' ? 7 : 10;
  const configuredThreshold = Number(settings.threshold);
  const threshold = Number.isInteger(configuredThreshold) && configuredThreshold > 0 ? configuredThreshold : defaultThreshold;
  const points = Math.max(0, Number(
    pointMode === 'daily'
      ? settings.dailyPoints || 0
      : settings.cumulativePoints || 0
  ));

  return {
    pointMode,
    points,
    threshold,
    remaining: Math.max(0, threshold - points),
    progress: Math.min(100, Math.round((points / threshold) * 100)),
    canDraw: points >= threshold
  };
}

module.exports = { getPointSummary };
