// A layer table unlike the reference one: a src/ root, no lib/, four layers, and every
// folder under src/features its own module (a split with an empty keep list).
module.exports = {
  roots: [{ path: 'src', modules: 'children' }],
  splits: [{ module: 'src/features', keep: [] }],
  layers: [['src/core'], ['src/store'], ['src/features', 'src/features/billing', 'src/features/reports'], ['src/ui']],
  names: ['Core', 'Store', 'Features', 'Screens'],
  testPaths: ['\\.spec\\.[a-z]+$'],
  assetExtensions: ['json'],
  tsConfig: 'tsconfig.json',
};
