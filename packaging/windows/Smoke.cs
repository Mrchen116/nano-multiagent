// Built only by CI. Serve the exact candidate files on loopback to exercise preparation
// before a tagged public release exists. The production manifest reader has no URL override.
using System;
using System.IO;
internal static class Smoke {
    static void AssertEqual(string expected, string actual, string label) {
        if (!String.Equals(expected, actual, StringComparison.Ordinal))
            throw new InvalidOperationException(label + ": expected '" + expected + "', got '" + actual + "'");
    }
    static void AssertParseUriRejected(string raw, string label) {
        try {
            var parsed = Launcher.ParseUri(raw);
            throw new InvalidOperationException(label + ": expected rejection, got '" + parsed + "'");
        } catch (InvalidDataException) {
            // Expected rejection.
        }
    }
    static void VerifyLauncherUriParsing() {
        AssertEqual("https://im.example.com",
            Launcher.ParseUri("crewden://connect?origin=https%3A%2F%2Fim.example.com"),
            "direct URI without slash");
        AssertEqual("https://im.example.com",
            Launcher.ParseUri("crewden://connect/?origin=https%3A%2F%2Fim.example.com"),
            "Windows-normalized URI with slash");
        AssertEqual("https://im.example.com",
            Launcher.ParseUri("crewden://connect/?origin=https%3A%2F%2Fim.example.com%2F"),
            "Windows-normalized URI with trailing origin slash");
        AssertEqual("https://im.example.com:8443",
            Launcher.ParseUri("CREWDEN://Connect/?origin=https%3A%2F%2Fim.example.com%3A8443"),
            "case-insensitive scheme and host with port");
        AssertParseUriRejected("crewden://connect/?origin=", "empty origin");
        AssertParseUriRejected("crewden://connect/?origin=http%3A%2F%2Fim.example.com", "cleartext HTTP origin");
        AssertParseUriRejected("crewden://connect/?origin=https%3A%2F%2Fim.example.com&extra=1", "extra query parameter");
        AssertParseUriRejected("crewden://connect/?origin=https%3A%2F%2Fim.example.com#frag", "fragment");
        AssertParseUriRejected("crewden://connect/extra?origin=https%3A%2F%2Fim.example.com", "unexpected path");
        AssertParseUriRejected("crewden://other/?origin=https%3A%2F%2Fim.example.com", "unexpected host");
        AssertParseUriRejected("crewden://connect/?origin=https%3A%2F%2Fim.example.com\"bad", "quote injection");
        AssertParseUriRejected("crewden://connect/?origin=" + new string('a', 4100), "oversized URI");
    }
    static int Main(string[] args) {
        VerifyLauncherUriParsing();
        var raw = File.ReadAllText(args[0]);
        var m = Package.Json.Deserialize<Package.Release>(raw);
        m.Raw = raw;
        m.Base = args[1];
        m.download_url = m.Base + m.package;
        Console.WriteLine(Package.Prepare(m, Console.WriteLine));
        return 0;
    }
}
