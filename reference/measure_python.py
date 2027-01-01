"""Reads Python files for measure.mjs. The files are parsed, never imported or run.

Run as `python3 -I measure_python.py`, with {"files": [...], "folders": [...]} on stdin. Prints
{"version", "modules", "files"}: `modules` has the shape of a dependency-cruiser graph, `files`
has each file's lines of code and functions. Standard library only, Python 3.8 or later.

For limits.mjs: {"texts": [...]} on stdin holds the code itself, since a commit is not on disk. Prints
{"version", "texts"}: sizes as above, with what each text imports and where it reads the environment.

Lines of code leave out blank lines, comments, and docstrings and other strings that stand alone.
A function's lines also leave out the inside of long strings (an SQL query, an HTML page), as
measure.mjs does for template text.
"""
import ast
import hashlib
import io
import json
import os
import sys
import threading
import tokenize

SKIP = {tokenize.COMMENT, tokenize.NL, tokenize.NEWLINE, tokenize.INDENT, tokenize.DEDENT, tokenize.ENCODING, tokenize.ENDMARKER}
STARTS = {getattr(tokenize, n) for n in ("FSTRING_START", "TSTRING_START") if hasattr(tokenize, n)}
ENDS = {getattr(tokenize, n) for n in ("FSTRING_END", "TSTRING_END") if hasattr(tokenize, n)}


def standard_names():
    """Names of the standard library; read from its folder before Python 3.10."""
    if hasattr(sys, "stdlib_module_names"):
        return set(sys.stdlib_module_names)
    home = os.path.dirname(os.__file__)
    found = set(sys.builtin_module_names)
    for folder in (home, os.path.join(home, "lib-dynload")):
        if os.path.isdir(folder):
            found.update(n.split(".")[0] for n in os.listdir(folder) if n != "site-packages")
    return found


STDLIB = standard_names()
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
    source = text.split("\n")  # not splitlines(): a form feed does not end a line for Python
    filled = {i for i, line in enumerate(source, 1) if line.strip()}
    code, inside, busy = set(), set(), set()
    opened = []  # f-strings are one token before Python 3.12 and many since; count them as one
    for tok in tokenize.generate_tokens(io.StringIO(text).readline):
        if tok.type in STARTS:
            opened.append(tok.start[0])
            continue
        if tok.type in ENDS:
            first, last = opened.pop(), tok.end[0]
        else:
            first, last = tok.start[0], tok.end[0]
        if opened or tok.type in SKIP:
            continue
        code.update(range(first, last + 1))
        if tok.type == tokenize.STRING or tok.type in ENDS:
            # The middle of a string; its first line is shared with code, its last may be.
            inside.update(range(first + 1, last))
        else:
            busy.update(range(first, last + 1))
    code = (code & filled) - (docs(tree) - busy)
    return code, inside


def functions(tree, code, inside, meanings=None):
    """Sizes; with `meanings` (what the names at the top of the file stand for) also what each does."""
    out = []
    todo = [(tree, "")]  # a list, not recursion: generated code can be nested very deep
    while todo:
        node, prefix = todo.pop()
        for child in ast.iter_child_nodes(node):
            if isinstance(child, DEF):
                span = range(child.lineno, child.end_lineno + 1)
                out.append({"name": prefix + child.name, "line": child.lineno, "lines": sum(1 for n in span if n in code and n not in inside)})
                if meanings is not None:
                    a = child.args
                    stars = {id(a.vararg): "*", id(a.kwarg): "**"}
                    args = [stars.get(id(x), "") + x.arg for x in arguments(a)]
                    # Places in the file that can be compared, as a position in the text would be.
                    span = [child.lineno * 100_000 + child.col_offset, child.end_lineno * 100_000 + child.end_col_offset]
                    out[-1].update(span=span, args=args)
                found = shape(child, isinstance(node, ast.ClassDef)) if meanings is not None else None
                if found:
                    out[-1].update(shape=found[0], size=found[1], outside={n: {"text": meanings[n]} for n in found[2] if n in meanings and n not in prefix.split(".")})
            named = isinstance(child, DEF + (ast.ClassDef,))
            todo.append((child, prefix + child.name + "." if named else prefix))
    return sorted(out, key=lambda f: f["line"])


SILENT = {"ctx", "type_comment", "annotation", "returns", "type_params", "kind"}
COMPREHENSION = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
CAPTURES = {"MatchAs": "name", "MatchStar": "name", "MatchMapping": "rest"}  # from Python 3.10


def is_stub(node):
    """pass, ..., or raise NotImplementedError."""
    if isinstance(node, ast.Raise):
        e = node.exc.func if isinstance(node.exc, ast.Call) else node.exc
        return getattr(e, "id", None) == "NotImplementedError"
    return isinstance(node, ast.Pass) or isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and node.value.value is Ellipsis


def arguments(a):
    return getattr(a, "posonlyargs", []) + a.args + [x for x in (a.vararg,) if x] + a.kwonlyargs + [x for x in (a.kwarg,) if x]


def names_in(body):
    """Names that belong to the function with this body: {name: itself, or None for one it takes from outside}."""
    own, outside = set(), {}
    todo = list(body)
    while todo:
        node = todo.pop()
        if isinstance(node, ast.Name) and not isinstance(node.ctx, ast.Load):
            own.add(node.id)
        elif isinstance(node, ast.ExceptHandler) and node.name:
            own.add(node.name)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            own.update(a.asname for a in node.names if a.asname)
        elif isinstance(node, ast.Global):
            outside.update((n, None) for n in node.names)
        elif isinstance(node, ast.Nonlocal):
            outside.update((n, False) for n in node.names)
        elif type(node).__name__ in CAPTURES and getattr(node, CAPTURES[type(node).__name__]):
            own.add(getattr(node, CAPTURES[type(node).__name__]))
        elif isinstance(node, DEF):
            own.add(node.name)
            continue
        elif isinstance(node, ast.Lambda):
            continue
        elif isinstance(node, COMPREHENSION):
            own.update(n.target.id for n in ast.walk(node) if isinstance(n, ast.NamedExpr))
            continue
        todo.extend(ast.iter_child_nodes(node))
    return {**{n: n for n in own}, **outside}


def shape(func, method):
    """(what a function does, as text that is the same for a copy of it; its size in syntax nodes; names from outside).

    Leaves out the docstring and annotations, and numbers the function's own variables. Names from
    outside stay. None for a stub, and for a function that holds a class, whose names are not variables.
    """
    body = func.body[1:] if ast.get_docstring(func, clean=False) is not None else func.body
    if all(is_stub(n) for n in body) or any(isinstance(n, ast.ClassDef) for n in ast.walk(func)):
        return None
    numbers, out, size, outside = {}, [], 0, set()

    def name(text, scopes):
        for scope in reversed(scopes):
            if scope.get(text, False) is False:
                continue  # not of this function, or nonlocal
            if scope[text] is None:
                break  # global
            out.append("#%d" % numbers.setdefault((id(scope), text), len(numbers)))
            return
        out.append(str(text))
        outside.add(text)

    def several(nodes, scopes):
        out.append("[")
        for n in nodes:
            write(n, scopes) if isinstance(n, ast.AST) else out.append(repr(n))
        out.append("]")

    def function(node, scopes, called):
        """Decorators and defaults belong to the place where the function stands."""
        nonlocal size
        a = node.args
        several(getattr(node, "decorator_list", []), scopes)
        several(a.defaults, scopes)
        several(a.kw_defaults, scopes)
        given = [x.arg for x in arguments(a)]
        inner = {n: n for n in given}
        if isinstance(node, ast.Lambda):
            inner.update(names_in([node.body]))
            content = [node.body]
        else:
            inner.update(names_in(node.body))
            content = node.body[1:] if ast.get_docstring(node, clean=False) is not None else node.body
        size += 1 + len(given)
        out.append("%d %d %d %s %s" % (len(getattr(a, "posonlyargs", [])), len(a.args), len(a.kwonlyargs), bool(a.vararg), bool(a.kwarg)))
        kept.append(inner)  # id() above needs every scope to stay alive
        scopes = scopes + [called, inner]
        for n in given:
            name(n, scopes)
        several(content, scopes)

    def write(node, scopes):
        nonlocal size
        if isinstance(node, ast.AnnAssign):
            if node.value is None:
                return
            node = ast.Assign(targets=[node.target], value=node.value)
        size += 1
        out.append(type(node).__name__)
        if isinstance(node, DEF + (ast.Lambda,)):
            if isinstance(node, DEF):
                name(node.name, scopes)
            return function(node, scopes, {})
        if isinstance(node, COMPREHENSION):
            inner = {n.id: n.id for g in node.generators for n in ast.walk(g.target) if isinstance(n, ast.Name) and not isinstance(n.ctx, ast.Load)}
            kept.append(inner)
            write(node.generators[0].iter, scopes)
            scopes = scopes + [inner]
            for i, g in enumerate(node.generators):
                write(g.target, scopes)
                if i:
                    write(g.iter, scopes)
                several(g.ifs, scopes)
                out.append(str(g.is_async))
            for part in (node.key, node.value) if isinstance(node, ast.DictComp) else (node.elt,):
                write(part, scopes)
            return
        for field, value in ast.iter_fields(node):
            if field in SILENT:
                continue
            if isinstance(node, ast.Name) or isinstance(node, ast.ExceptHandler) and field == "name" and value or field == CAPTURES.get(type(node).__name__) and value:
                name(value, scopes)
            elif isinstance(node, ast.alias) and field == "asname" and value:
                name(value, scopes)
            elif isinstance(node, (ast.Global, ast.Nonlocal)):
                for n in value:
                    name(n, scopes)
            elif isinstance(value, ast.AST):
                write(value, scopes)
            elif isinstance(value, list):
                several(value, scopes)
            else:
                out.append(repr(value))

    kept = []
    size += 1
    out.append(type(func).__name__)
    function(func, [], {} if method else {func.name: func.name})
    return "\n".join(out), size, outside


def short(text):
    """Stands for a text that is only compared: it goes out once for every function that uses it."""
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()[:16]


def meanings(tree, file, modules):
    """What each name at the top of a file stands for: an import, or the code that defines it."""
    out = {}
    folder = os.path.relpath(os.path.dirname(file) or ".", modules.roots(file)[0] or ".")
    here = [] if folder == "." else folder.split(os.sep)

    def add(name, text):
        out[name] = out[name] + "\n" + text if name in out else text

    todo = list(tree.body)[::-1]
    while todo:
        node = todo.pop()
        if isinstance(node, ast.ImportFrom):
            base = here[: len(here) - node.level + 1] if node.level else []
            for a in node.names:
                add(a.asname or a.name, "import %s %s" % (".".join(base + ([node.module] if node.module else [])), a.name))
        elif isinstance(node, ast.Import):
            for a in node.names:
                add(a.asname or a.name.split(".")[0], "import " + (a.name if a.asname else a.name.split(".")[0]))
        elif isinstance(node, DEF + (ast.ClassDef,)):
            found = shape(node, False) if isinstance(node, DEF) else None
            add(node.name, short(found[0] if found else ast.dump(node)))
        elif isinstance(node, (ast.Assign, ast.AnnAssign, ast.AugAssign)):
            value = short(ast.dump(node.value)) if node.value else ""
            for target in node.targets if isinstance(node, ast.Assign) else [node.target]:
                for n in ast.walk(target):
                    if isinstance(n, ast.Name):
                        add(n.id, value)
        elif isinstance(node, (ast.If, ast.Try, ast.With)):
            inside = list(node.body) + [x for h in getattr(node, "handlers", []) for x in h.body] + getattr(node, "orelse", []) + getattr(node, "finalbody", [])
            todo.extend(inside[::-1])
    return out


class Modules:
    """Finds the file behind an import, among the files given."""

    def __init__(self, files, folders):
        self.files = set(files)
        self.dirs = set()
        for f in files:
            d = os.path.dirname(f)
            while d and d not in self.dirs:
                self.dirs.add(d)
                d = os.path.dirname(d)
        self.packages = {}  # folder -> has an __init__.py on disk
        self.known_roots = {}
        self.shared = [""]
        for f in ["src"] + [f for f in folders if f != "."]:
            if not self.is_package(f):
                self.shared.append(f)
            self.shared.append(os.path.dirname(f))

    def on_disk(self, parts, root):
        """There, but not among the files given: an ignored folder, for example."""
        path = os.path.join(root, *parts)
        return os.path.exists(path + ".py") or self.is_package(path)

    def is_package(self, folder):
        if folder not in self.packages:
            self.packages[folder] = os.path.exists(os.path.join(folder, "__init__.py"))
        return self.packages[folder]

    def file_of(self, parts, root):
        base = "/".join(([root] if root else []) + parts)
        for f in ((base + "/" if base else "") + "__init__.py", base + ".py"):
            if f in self.files:
                return f
        return None

    def is_folder(self, parts, root):
        base = "/".join(([root] if root else []) + parts)
        return not base or base in self.dirs

    def roots(self, file):
        """Folders an absolute import in `file` may start from: the one above its package first."""
        folder = os.path.dirname(file)
        if folder not in self.known_roots:
            top = folder
            while top and self.is_package(top):
                top = os.path.dirname(top)
            self.known_roots[folder] = list(dict.fromkeys([top] + self.shared))
        return self.known_roots[folder]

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


def owner(chain):
    """What has to be called for code inside these functions and classes to run; None when it runs at load."""
    for n in range(len(chain) - 1, -1, -1):
        if chain[n][1]:
            made = chain[n][0] in ("__init__", "__new__", "__post_init__") and n > 0
            return chain[n - 1][0] if made else chain[n][0]
    return None


def called_at_load(tree):
    """Names that are called while the file loads, directly or by something that is."""
    classes = {n.name for n in ast.walk(tree) if isinstance(n, ast.ClassDef)} | {"self", "cls"}

    def name_of(f):
        """The function meant, when it can be one of this file: f(), self.f(), Some.f() or Some().f()."""
        if isinstance(f, ast.Name):
            return f.id
        if isinstance(f, ast.Attribute):
            on = f.value.func if isinstance(f.value, ast.Call) else f.value
            return f.attr if isinstance(on, ast.Name) and on.id in classes else None
        return None

    calls = {}  # owner -> names called there
    todo = [(tree, ())]
    while todo:
        node, chain = todo.pop()
        if isinstance(node, ast.Call):
            calls.setdefault(owner(chain), set()).add(name_of(node.func))
        body = None
        if isinstance(node, DEF + (ast.ClassDef,)):
            for d in node.decorator_list:
                calls.setdefault(owner(chain), set()).add(name_of(d))
            body = chain + ((node.name, isinstance(node, DEF)),)
        elif isinstance(node, ast.Lambda):
            body = chain + (("<lambda>", True),)
        elif isinstance(node, ast.If) and isinstance(node.test, ast.Compare) and getattr(node.test.left, "id", None) == "__name__":
            todo.extend((child, chain) for child in node.orelse)  # runs only as a program, not when imported
            continue
        # Decorators, default values and base classes run where the function or class stands.
        inside = node.body if isinstance(getattr(node, "body", None), list) else [getattr(node, "body", None)]
        inner = {id(child) for child in inside} if body else set()
        todo.extend((child, body if id(child) in inner else chain) for child in ast.iter_child_nodes(node))
    done, todo = set(), list(calls.get(None, ()))
    while todo:
        name = todo.pop()
        if name is None or name in done:
            continue
        done.add(name)
        todo.extend(calls.get(name, ()))
    return done


def imports(tree):
    """(node, only for type checking, the function that has to be called first or None) for every import."""
    todo = [(tree, False, ())]
    while todo:
        node, typing, chain = todo.pop()
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            yield node, typing, owner(chain)
            continue
        guard = set()
        if isinstance(node, ast.If) and getattr(node.test, "id", getattr(node.test, "attr", None)) == "TYPE_CHECKING":
            guard = {id(child) for child in node.body}
        if isinstance(node, DEF + (ast.ClassDef,)):
            chain = chain + ((node.name, isinstance(node, DEF)),)
        todo.extend((child, typing or id(child) in guard, chain) for child in ast.iter_child_nodes(node))


def dependencies(file, tree, modules):
    out = []
    lazy = False  # the import at hand runs only when something calls its function later
    called = None

    def add(target, spec, typing):
        kinds = ["local", "import"] + (["type-only"] if typing else [])
        out.append({"module": spec, "resolved": target, "dependencyTypes": kinds, **({"dynamic": True} if lazy else {})})

    def missing(spec, typing):
        """A local file that is not among those given: ignored, compiled, or made at build time."""
        out.append({"module": spec, "resolved": spec, "dependencyTypes": ["unknown"] + (["type-only"] if typing else []), "couldNotResolve": True, "local": True})

    def absolute(parts, names, typing):
        # A local file with a standard name is almost never what is meant, unless it is spelled out.
        root = modules.roots(file)[0]
        spelled = len(parts) > 1 and modules.file_of(parts, root)
        if parts[0] in STDLIB and not spelled:
            kind = {"coreModule": True} if parts[0] != "sqlite3" else {}
            out.append({"module": parts[0], "resolved": parts[0], "dependencyTypes": ["core"] + (["type-only"] if typing else []), **kind})
            return
        for root in modules.roots(file):
            found = modules.targets(parts, names, root)
            if found is not None:
                for f in found:
                    add(f, ".".join(parts), typing)
                return
        spec = ".".join(parts)
        if any(modules.file_of(parts[:1], r) or modules.on_disk(parts, r) for r in modules.roots(file)):
            missing(spec, typing)
        else:
            out.append({"module": spec, "resolved": spec, "dependencyTypes": ["npm", "import"] + (["type-only"] if typing else [])})

    for node, typing, function in imports(tree):
        if function and called is None:
            called = called_at_load(tree)
        lazy = bool(function) and function not in called
        if isinstance(node, ast.Import):
            for alias in node.names:
                absolute(alias.name.split("."), [], typing)
            continue
        names = [a.name for a in node.names if a.name != "*"]
        if not node.level:
            absolute(node.module.split("."), names, typing)
            continue
        spec = "." * node.level + (node.module or "")
        folder = os.path.dirname(file)
        base = folder.split("/") if folder else []
        up = node.level - 1
        if up > len(base):
            missing(spec, typing)
            continue
        parts = base[: len(base) - up] + (node.module.split(".") if node.module else [])
        found = modules.targets(parts, names, "")
        if not found:
            missing(spec, typing)
            continue
        for f in found:
            add(f, "." * node.level + (node.module or ""), typing)
    return out


ENVIRONMENT = {"environ", "environb", "getenv", "getenvb"}


def uses(tree):
    """(absolute imports as {"names", "line"}, lines that read the environment). Relative imports are the repo's own code."""
    found, env, os_names = [], [], set()
    for node, typing, _ in imports(tree):
        if typing:
            continue
        if isinstance(node, ast.Import):
            found.extend({"names": [a.name], "line": node.lineno} for a in node.names)
            os_names.update(a.asname or "os" for a in node.names if a.name == "os" or a.name.startswith("os.") and not a.asname)
        elif not node.level:
            found.append({"names": [node.module] + ["%s.%s" % (node.module, a.name) for a in node.names], "line": node.lineno})
            if node.module == "os" and any(a.name in ENVIRONMENT for a in node.names):
                env.append(node.lineno)
    for node in ast.walk(tree):
        if isinstance(node, ast.Attribute) and node.attr in ENVIRONMENT and isinstance(node.value, ast.Name) and node.value.id in os_names:
            env.append(node.lineno)
        elif isinstance(node, ast.Call) and getattr(node.func, "id", getattr(node.func, "attr", None)) in ("import_module", "__import__"):
            for arg in node.args[:1] + [k.value for k in node.keywords if k.arg == "name"]:
                if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                    found.append({"names": [arg.value], "line": node.lineno})
    return sorted(found, key=lambda u: u["line"]), sorted(env)


def read_text(text):
    """`text` holds one character per byte, so that the file's own encoding line can be honored."""
    try:
        raw = text.encode("latin-1")
        text = raw.decode(tokenize.detect_encoding(io.BytesIO(raw).readline)[0])
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        tree = ast.parse(text)
        code, inside = code_lines(text, tree)
        found, env = uses(tree)
        return {"lines": len(code), "functions": functions(tree, code, inside), "imports": found, "env": env}
    except (SyntaxError, ValueError, LookupError, RecursionError, MemoryError, tokenize.TokenError) as e:
        return {"error": getattr(e, "msg", None) or str(e) or type(e).__name__, "line": getattr(e, "lineno", None)}


def main():
    request = json.load(sys.stdin.buffer)  # always UTF-8, unlike the console's own encoding
    if "texts" in request:
        json.dump({"version": "%d.%d" % sys.version_info[:2], "texts": [read_text(t) for t in request["texts"]]}, sys.stdout)
        return
    modules = Modules(request["files"], request["folders"])
    graph, sizes = [], {}
    for file in request["files"]:
        text = None
        try:
            with tokenize.open(file) as f:
                text = f.read()
            tree = ast.parse(text)
            code, inside = code_lines(text, tree)
            sizes[file] = {"lines": len(code), "functions": functions(tree, code, inside, meanings=meanings(tree, file, modules))}
            deps = dependencies(file, tree, modules)
        except (SyntaxError, ValueError, LookupError, RecursionError, MemoryError, OSError, tokenize.TokenError) as e:
            if text is None:
                try:
                    with open(file, encoding="utf-8", errors="replace") as f:
                        text = f.read()
                except (OSError, ValueError):
                    text = ""
            rough = sum(1 for line in text.split("\n") if line.strip() and not line.strip().startswith("#"))
            sizes[file] = {"lines": rough, "functions": [], "error": type(e).__name__}
            deps = []
        graph.append({"source": file, "dependencies": deps})
    json.dump({"version": "%d.%d" % sys.version_info[:2], "modules": graph, "files": sizes}, sys.stdout)


if __name__ == "__main__":
    # Parsing deeply nested code needs a deep stack; a thread can be given one.
    sys.setrecursionlimit(20_000)
    try:
        threading.stack_size(256 * 1024 * 1024)
    except (ValueError, RuntimeError):
        pass  # the default will do for ordinary code
    worker = threading.Thread(target=main)
    try:
        worker.start()
    except RuntimeError:  # no memory for the deep stack
        main()
    else:
        worker.join()
