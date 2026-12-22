# Offline Python profiles

The build publishes `python-base`, `python-numpy` and `python-ml` using
Pyodide 314.0.8 / Python 3.14.2. Base contains no additional packages;
NumPy contains NumPy alone; ML includes NumPy, SciPy, scikit-learn, joblib
and threadpoolctl. Selecting base does not require the other profiles' wheels.

The five wheels are vendored for offline builds after the existing npm
bootstrap. `artifacts.json` pins their sizes, SHA-256, ABI and dependency graph
against the installed Pyodide lock. Build validation rejects missing, additional
or changed wheel files, incompatible lock metadata and missing or changed notices.
Wheel URLs retain their original basenames under SHA-256 directories.

Distribute the complete generated runtime directory, including
`licenses/python-profiles/index.json` and all of its referenced full notice texts.
The index links each notice to its package, public source and byte hash;
`artifacts.json` pins the index identity. Notice files have an additional `.txt`
suffix to retain upstream bytes without treating upstream code or Markdown as
application source for formatting. Source-license supersets include notices for
some build, documentation and test components, without asserting all are linked.

Artifact identities and public source notices provide engineering provenance,
not a signed build attestation or a byte-for-byte reconstruction of upstream
builds. Profile packaging does not establish browser preparation, file isolation
or repeat-transfer behavior; those require execution integration verification.
