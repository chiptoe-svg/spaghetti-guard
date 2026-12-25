"""Reads Python files for measure.mjs. The files are parsed, never imported or run.

Run as `python3 -I measure_python.py`, with {"files": [...], "folders": [...]} on stdin. Prints
{"version", "modules", "files"}: `modules` has the shape of a dependency-cruiser graph, `files`
has each file's lines of code and functions. Standard library only, Python 3.8 or later.

Lines of code leave out blank lines, comments, and docstrings and other strings that stand alone. A function's lines also leave out
the inside of long strings (an SQL query, an HTML page), as measure.mjs does for template text.
"""
import ast
import io
import json
import os
import sys
import tokenize

SKIP = {tokenize.COMMENT, tokenize.NL, tokenize.NEWLINE, tokenize.INDENT, tokenize.DEDENT, tokenize.ENCODING, tokenize.ENDMARKER}
FSTRING_TEXT = {getattr(tokenize, n) for n in ("FSTRING_MIDDLE", "TSTRING_MIDDLE") if hasattr(tokenize, n)}
STDLIB = set(getattr(sys, "stdlib_module_names", ())) or set(sys.builtin_module_names)
DEF = (ast.FunctionDef, ast.AsyncFunctionDef)


def docs(tree):
    """Line numbers taken up by strings that stand alone: docstrings, and notes under a setting."""
    out = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
            out.update(range(node.lineno, node.end_lineno + 1))
    return out


def code_lines(text, tree):
    """(lines that hold code, those of them that are only the inside of a string)."""
    source = text.splitlines()
    filled = {i for i, line in enumerate(source, 1) if line.strip()}
    code, inside = set(), set()
    for tok in tokenize.generate_tokens(io.StringIO(text).readline):
        if tok.type in SKIP:
            continue
        first, last = tok.start[0], tok.end[0]
        code.update(range(first, last + 1))
        if tok.type == tokenize.STRING or tok.type in FSTRING_TEXT:
            # The middle of a string; its first line is shared with code, its last may be.
            inside.update(range(first + 1, last))
    code = (code & filled) - docs(tree)
    return code, inside


def functions(tree, code, inside):
    out = []

    def visit(node, prefix):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, DEF):
                span = range(child.lineno, child.end_lineno + 1)
                out.append({"name": prefix + child.name, "line": child.lineno, "lines": sum(1 for n in span if n in code and n not in inside)})
            named = isinstance(child, DEF + (ast.ClassDef,))
            visit(child, prefix + child.name + "." if named else prefix)

    visit(tree, "")
    return out


class Modules:
    """Finds the file behind an import, among the files given."""

    def __init__(self, files, folders):
        self.files = set(files)
        self.shared = [""]
        for f in ["src"] + [f for f in folders if f != "."]:
            if not os.path.exists(os.path.join(f, "__init__.py")):
                self.shared.append(f)
            self.shared.append(os.path.dirname(f))

    def file_of(self, parts, root):
        base = "/".join(([root] if root else []) + parts)
        for f in (base + ".py", (base + "/" if base else "") + "__init__.py"):
            if f in self.files:
                return f
        return None

    def is_folder(self, parts, root):
        base = "/".join(([root] if root else []) + parts)
        return any(f.startswith(base + "/") for f in self.files)

    def roots(self, file):
        """Folders an absolute import in `file` may start from: the one above its package first."""
        top = os.path.dirname(file)
        while top and os.path.exists(os.path.join(top, "__init__.py")):
            top = os.path.dirname(top)
        return list(dict.fromkeys([top] + self.shared))

    def targets(self, parts, names, root):
        """Files that `from parts import names` loads from, or None when `parts` is not local."""
        here = self.file_of(parts, root)
        if here is None and not self.is_folder(parts, root):
            return None
        found, rest = [], False
        for name in names:
            f = self.file_of(parts + [name], root)
            if f:
                found.append(f)
            else:
                rest = True
        if (rest or not names) and here:
            found.append(here)
        return found


def imports(tree):
    """(node, only for type checking) for every import, wherever it stands."""

    def visit(node, typing):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            yield node, typing
            return
        if isinstance(node, ast.If):
            test = node.test
            if getattr(test, "id", getattr(test, "attr", None)) == "TYPE_CHECKING":
                for child in node.body:
                    yield from visit(child, True)
                for child in node.orelse:
                    yield from visit(child, typing)
                return
        for child in ast.iter_child_nodes(node):
            yield from visit(child, typing)

    return visit(tree, False)


def dependencies(file, tree, modules):
    out = []

    def add(target, spec, typing):
        kinds = ["local", "import"] + (["type-only"] if typing else [])
        out.append({"module": spec, "resolved": target, "dependencyTypes": kinds})

    def absolute(parts, names, typing):
        if parts[0] in STDLIB:  # a local file with such a name is almost never what is meant
            kind = {"coreModule": True} if parts[0] != "sqlite3" else {}
            out.append({"module": parts[0], "resolved": parts[0], "dependencyTypes": ["core"] + (["type-only"] if typing else []), **kind})
            return
        for root in modules.roots(file):
            found = modules.targets(parts, names, root)
            if found is not None:
                for f in found:
                    add(f, ".".join(parts), typing)
                return
        # `import a.b.c` where c is not a file: a missing one if a is local, else a package.
        spec = ".".join(parts)
        local = any(modules.file_of(parts[:1], r) or modules.is_folder(parts[:1], r) for r in modules.roots(file))
        kinds = ["unknown"] if local else ["npm", "import"]
        dep = {"module": "./" + spec if local else spec, "resolved": spec, "dependencyTypes": kinds + (["type-only"] if typing else [])}
        if local:
            dep["couldNotResolve"] = True
        out.append(dep)

    for node, typing in imports(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                absolute(alias.name.split("."), [], typing)
            continue
        names = [a.name for a in node.names if a.name != "*"]
        if not node.level:
            absolute(node.module.split("."), names, typing)
            continue
        base = os.path.dirname(file).split("/") if os.path.dirname(file) else []
        up = node.level - 1
        base = base[: len(base) - up] if up else base
        parts = base + (node.module.split(".") if node.module else [])
        found = modules.targets(parts, names, "") if parts else None
        if found is None:
            spec = "." * node.level + (node.module or "")
            out.append({"module": spec, "resolved": spec, "dependencyTypes": ["unknown"], "couldNotResolve": True})
            continue
        for f in found:
            add(f, "." * node.level + (node.module or ""), typing)
    return out


def main():
    request = json.load(sys.stdin)
    modules = Modules(request["files"], request["folders"])
    graph, sizes = [], {}
    for file in request["files"]:
        text = ""
        try:
            with tokenize.open(file) as f:
                text = f.read()
            tree = ast.parse(text)
            code, inside = code_lines(text, tree)
            sizes[file] = {"lines": len(code), "functions": functions(tree, code, inside)}
            deps = dependencies(file, tree, modules)
        except (SyntaxError, ValueError, UnicodeError, RecursionError, tokenize.TokenError) as e:
            if not text:
                with open(file, encoding="utf-8", errors="replace") as f:
                    text = f.read()
            rough = sum(1 for line in text.splitlines() if line.strip() and not line.strip().startswith("#"))
            sizes[file] = {"lines": rough, "functions": [], "error": type(e).__name__}
            deps = []
        graph.append({"source": file, "dependencies": deps})
    json.dump({"version": "%d.%d" % sys.version_info[:2], "modules": graph, "files": sizes}, sys.stdout)


if __name__ == "__main__":
    main()
