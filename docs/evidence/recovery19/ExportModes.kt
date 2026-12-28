package app.bookshelf.desktop

import java.io.ByteArrayOutputStream
import java.io.FileNotFoundException
import java.io.IOException
import java.io.OutputStream

// Standalone JVM check against the Android debug build's Kotlin classes.
fun main() {
    val data = byteArrayOf(1, 2, 3)
    val modes = mutableListOf<String>()
    val out = ByteArrayOutputStream()
    openExportStream({ modes.add(it); out }, { error("Unexpected size lookup") }).use { it.write(data) }
    check(modes == listOf("wt") && out.toByteArray().contentEquals(data))

    for (error in listOf(IllegalArgumentException(), UnsupportedOperationException(), FileNotFoundException())) {
        for (size in listOf(0L, 8L, -1L, null)) {
            modes.clear()
            out.reset()
            val result = runCatching {
                openExportStream({ mode ->
                    modes.add(mode)
                    if (mode == "wt") throw error
                    out
                }, { size }).use { it.write(data) }
            }
            if (size == 0L) {
                check(result.isSuccess && modes == listOf("wt", "w") && out.toByteArray().contentEquals(data))
            } else {
                check(result.exceptionOrNull() === error && modes == listOf("wt") && out.size() == 0)
            }
        }
    }
    for (failure in listOf("permission", "null", "write", "close")) {
        modes.clear()
        val result = runCatching {
            openExportStream({ mode ->
                modes.add(mode)
                when (failure) {
                    "permission" -> throw SecurityException()
                    "null" -> null
                    else -> object : OutputStream() {
                        override fun write(value: Int) { if (failure == "write") throw IOException() }
                        override fun close() { if (failure == "close") throw IOException() }
                    }
                }
            }, { 0L }).use { it.write(data) }
        }
        check(result.isFailure && modes == listOf("wt"))
    }
    println("17 export mode cases passed")
}
